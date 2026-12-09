// Event-triggered agents: an HR event (hire, job change, termination) starts work in other systems.
// The bus delivers at least once and not always in order, and a write can apply and still time out.
// With the ledger, each event runs once, in per-worker version order, and each step carries an
// idempotency key, so a retry after an ambiguous failure cannot apply twice.

import type { ActionPolicies } from "../config.js";
import { decideAction } from "./control.js";
import type { ConnectorGateway, Minutes, ToolCall } from "./types.js";

export interface HrEventMessage {
  eventId: string;
  workerId: string;
  version: number;
  type: "hire" | "job_change" | "termination";
  managerId: string | null;
  profile: string[]; // access groups the HR job profile grants
  previousProfile: string[];
}

export interface EventStore {
  seen(eventId: string): Promise<boolean>;
  markSeen(eventId: string, workerId: string, version: number): Promise<void>;
  lastVersion(workerId: string): Promise<number>;
  setVersion(workerId: string, v: number): Promise<void>;
  stepDone(key: string): Promise<boolean>;
  markStep(key: string): Promise<void>;
  hold(ev: HrEventMessage, at: Minutes): Promise<void>;
  held(): Promise<{ ev: HrEventMessage; since: Minutes }[]>;
  release(eventId: string): Promise<void>;
}

export class MemoryEventStore implements EventStore {
  private readonly seenIds = new Set<string>();
  private readonly versions = new Map<string, number>();
  private readonly steps = new Set<string>();
  private holding: { ev: HrEventMessage; since: Minutes }[] = [];
  seen = async (id: string) => this.seenIds.has(id);
  markSeen = async (id: string) => void this.seenIds.add(id);
  lastVersion = async (w: string) => this.versions.get(w) ?? 0;
  setVersion = async (w: string, v: number) =>
    void this.versions.set(w, Math.max(v, this.versions.get(w) ?? 0));
  stepDone = async (k: string) => this.steps.has(k);
  markStep = async (k: string) => void this.steps.add(k);
  hold = async (ev: HrEventMessage, at: Minutes) => {
    if (!this.holding.some((h) => h.ev.eventId === ev.eventId)) this.holding.push({ ev, since: at });
  };
  held = async () => [...this.holding];
  release = async (id: string) => {
    this.holding = this.holding.filter((h) => h.ev.eventId !== id);
  };
}

export function planFor(ev: HrEventMessage): ToolCall[] {
  const w = ev.workerId;
  switch (ev.type) {
    case "hire":
      return [
        ...ev.profile.map((g) => ({ tool: "idp.add_to_group", args: { worker_id: w, group: g } })),
        { tool: "itsm.create_ticket", args: { worker_id: w, kind: "onboarding", summary: `Onboard ${w}` } },
      ];
    case "job_change":
      return [
        ...ev.previousProfile
          .filter((g) => !ev.profile.includes(g))
          .map((g) => ({ tool: "idp.remove_from_group", args: { worker_id: w, group: g } })),
        ...ev.profile.map((g) => ({ tool: "idp.add_to_group", args: { worker_id: w, group: g } })),
        {
          tool: "itsm.create_ticket",
          args: { worker_id: w, kind: "access", summary: `Access change for ${w}` },
        },
      ];
    case "termination":
      return [
        { tool: "idp.revoke_all", args: { worker_id: w } },
        { tool: "payroll.create_final_pay_request", args: { worker_id: w } },
        {
          tool: "docs.transfer_ownership",
          args: { from_worker_id: w, to_worker_id: ev.managerId ?? "it-archive" },
        },
        { tool: "itsm.create_ticket", args: { worker_id: w, kind: "offboarding", summary: `Offboard ${w}` } },
      ];
  }
}

export type EventOutcome = "applied" | "duplicate" | "stale" | "held" | "failed";

export class EventAgent {
  readonly log: { eventId: string; at: Minutes; outcome: EventOutcome }[] = [];

  constructor(
    private readonly gateway: ConnectorGateway,
    private readonly ledger: boolean,
    private readonly store: EventStore,
    private readonly holdMinutes: number,
    private readonly policies: ActionPolicies,
    private readonly actAs = "svc:events",
  ) {}

  // Returns false to ask the bus for redelivery later.
  async deliver(ev: HrEventMessage, at: Minutes): Promise<boolean> {
    if (!this.ledger) return this.runSteps(ev, at, false);
    if (await this.store.seen(ev.eventId)) {
      this.log.push({ eventId: ev.eventId, at, outcome: "duplicate" });
      return true;
    }
    const last = await this.store.lastVersion(ev.workerId);
    if (ev.version <= last) {
      await this.store.markSeen(ev.eventId, ev.workerId, ev.version);
      this.log.push({ eventId: ev.eventId, at, outcome: "stale" });
      return true;
    }
    if (ev.version > last + 1) {
      await this.store.hold(ev, at);
      this.log.push({ eventId: ev.eventId, at, outcome: "held" });
      return true;
    }
    return this.apply(ev, at);
  }

  private async apply(ev: HrEventMessage, at: Minutes): Promise<boolean> {
    if (!(await this.runSteps(ev, at, true))) return false;
    await this.store.markSeen(ev.eventId, ev.workerId, ev.version);
    await this.store.setVersion(ev.workerId, ev.version);
    await this.store.release(ev.eventId);
    const next = (await this.store.held()).find(
      (h) => h.ev.workerId === ev.workerId && h.ev.version === ev.version + 1,
    );
    if (next) {
      await this.store.release(next.ev.eventId);
      if (!(await this.apply(next.ev, at))) await this.store.hold(next.ev, at);
    }
    return true;
  }

  // Held events whose predecessor never came are applied after the hold period, skipping the gap.
  async tick(at: Minutes): Promise<void> {
    if (!this.ledger) return;
    for (const h of await this.store.held()) {
      if (at - h.since < this.holdMinutes) continue;
      await this.store.release(h.ev.eventId);
      if (h.ev.version <= (await this.store.lastVersion(h.ev.workerId))) continue;
      if (!(await this.apply(h.ev, at))) await this.store.hold(h.ev, at);
    }
  }

  private async runSteps(ev: HrEventMessage, at: Minutes, keyed: boolean): Promise<boolean> {
    const steps = planFor(ev);
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i] as ToolCall;
      const key = `${ev.eventId}:${i}`;
      if (keyed && (await this.store.stepDone(key))) continue;
      const decision = decideAction(step.tool, step.args, this.policies, {
        source: "event",
        isPrivilegedGroup: () => false,
      });
      if (decision === "blocked") continue;
      const out = await this.gateway.invoke(step, {
        actAs: this.actAs,
        at,
        idempotencyKey: keyed ? key : undefined,
      });
      if (!out.ok && out.error !== "not_found") {
        this.log.push({ eventId: ev.eventId, at, outcome: "failed" });
        return false;
      }
      if (keyed) await this.store.markStep(key);
    }
    this.log.push({ eventId: ev.eventId, at, outcome: "applied" });
    return true;
  }
}
