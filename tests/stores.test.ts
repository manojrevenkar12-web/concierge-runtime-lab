// Runs against real Postgres and Redis when CRL_TEST_DATABASE_URL / CRL_TEST_REDIS_URL are set (CI).
import { Redis } from "ioredis";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { loadRuntime } from "../src/config.js";
import { EventAgent, type HrEventMessage } from "../src/runtime/events.js";
import { migrate, PgEventStore } from "../src/service/pg.js";
import { RedisCache } from "../src/service/redis.js";
import { smallWorld } from "./helpers.js";

const db = process.env.CRL_TEST_DATABASE_URL;
const rd = process.env.CRL_TEST_REDIS_URL;

describe.skipIf(!db)("Postgres event ledger", () => {
  it("applies each event once across two workers sharing the database", async () => {
    const pool = new pg.Pool({ connectionString: db });
    await migrate(pool);
    await pool.query("truncate event_inbox, worker_versions, event_steps, event_hold");
    const { actions } = loadRuntime();
    const world = smallWorld(1);
    const w = [...world.company.workers.values()][7]!;
    const ev: HrEventMessage = {
      eventId: "PG-1",
      workerId: w.id,
      version: 1,
      type: "termination",
      managerId: w.managerId,
      profile: [],
      previousProfile: [],
    };
    const a = new EventAgent(world.connectors, true, new PgEventStore(pool), 60, actions);
    const b = new EventAgent(world.connectors, true, new PgEventStore(pool), 60, actions);
    await a.deliver(ev, 1);
    await b.deliver(ev, 2);
    expect(
      world.connectors.effects.filter((e) => e.tool === "payroll.create_final_pay_request"),
    ).toHaveLength(1);
    const late: HrEventMessage = {
      ...ev,
      eventId: "PG-0",
      version: 1,
      type: "job_change",
      profile: ["app-jira"],
    };
    await b.deliver(late, 3);
    expect(world.company.groups.get(w.id)?.size ?? 0).toBe(0);
    await pool.end();
  });
});

describe.skipIf(!rd)("Redis cache", () => {
  it("stores and expires entries", async () => {
    const redis = new Redis(rd as string);
    const c = new RedisCache<{ v: number }>(redis, "crl-test:");
    await c.set("k", { v: 1 }, 0, 1);
    expect(await c.get("k", 0)).toEqual({ v: 1 });
    expect(await redis.ttl("crl-test:k")).toBeGreaterThan(0);
    await redis.quit();
  });
});
