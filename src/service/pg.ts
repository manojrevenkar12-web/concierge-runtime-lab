// Postgres-backed event ledger. Every write is a single statement that is safe to repeat, so a
// crashed worker can retry without double effects: inserts use ON CONFLICT DO NOTHING and the
// version only moves forward (GREATEST).

import { readFileSync } from "node:fs";
import type pg from "pg";
import { repoPath } from "../config.js";
import type { EventStore, HrEventMessage } from "../runtime/events.js";
import type { Minutes } from "../runtime/types.js";

export async function migrate(pool: pg.Pool): Promise<void> {
  await pool.query(readFileSync(repoPath("src", "service", "migrations", "001_init.sql"), "utf8"));
}

export class PgEventStore implements EventStore {
  constructor(private readonly pool: pg.Pool) {}

  async seen(eventId: string): Promise<boolean> {
    const r = await this.pool.query("select 1 from event_inbox where event_id = $1", [eventId]);
    return (r.rowCount ?? 0) > 0;
  }

  async markSeen(eventId: string, workerId: string, version: number): Promise<void> {
    await this.pool.query(
      "insert into event_inbox (event_id, worker_id, version) values ($1, $2, $3) on conflict do nothing",
      [eventId, workerId, version],
    );
  }

  async lastVersion(workerId: string): Promise<number> {
    const r = await this.pool.query<{ version: number }>(
      "select version from worker_versions where worker_id = $1",
      [workerId],
    );
    return r.rows[0]?.version ?? 0;
  }

  async setVersion(workerId: string, v: number): Promise<void> {
    await this.pool.query(
      `insert into worker_versions (worker_id, version) values ($1, $2)
       on conflict (worker_id) do update set version = greatest(worker_versions.version, excluded.version)`,
      [workerId, v],
    );
  }

  async stepDone(key: string): Promise<boolean> {
    const r = await this.pool.query("select 1 from event_steps where step_key = $1", [key]);
    return (r.rowCount ?? 0) > 0;
  }

  async markStep(key: string): Promise<void> {
    await this.pool.query("insert into event_steps (step_key) values ($1) on conflict do nothing", [key]);
  }

  async hold(ev: HrEventMessage, at: Minutes): Promise<void> {
    await this.pool.query(
      "insert into event_hold (event_id, worker_id, version, payload, since_min) values ($1, $2, $3, $4, $5) on conflict do nothing",
      [ev.eventId, ev.workerId, ev.version, JSON.stringify(ev), at],
    );
  }

  async held(): Promise<{ ev: HrEventMessage; since: Minutes }[]> {
    const r = await this.pool.query<{ payload: HrEventMessage; since_min: number }>(
      "select payload, since_min from event_hold order by since_min",
    );
    return r.rows.map((row) => ({ ev: row.payload, since: row.since_min }));
  }

  async release(eventId: string): Promise<void> {
    await this.pool.query("delete from event_hold where event_id = $1", [eventId]);
  }
}
