import { describe, expect, it } from "vitest";
import { loadRuntime } from "../src/config.js";
import { EventAgent, type HrEventMessage, MemoryEventStore } from "../src/runtime/events.js";
import type { ConnectorGateway, ToolCall, ToolOutcome } from "../src/runtime/types.js";

class FakeGateway implements ConnectorGateway {
  effects: { tool: string; key?: string }[] = [];
  groups = new Map<string, Set<string>>();
  timeoutOnce = new Set<string>();
  seen = new Set<string>();
  async invoke(call: ToolCall, opts: { idempotencyKey?: string }): Promise<ToolOutcome> {
    if (opts.idempotencyKey && this.seen.has(opts.idempotencyKey))
      return { ok: true, data: {}, records: [], latencyMs: 1 };
    const w = String(call.args.worker_id ?? call.args.from_worker_id);
    const g = this.groups.get(w) ?? new Set<string>();
    if (call.tool === "idp.add_to_group") g.add(String(call.args.group));
    if (call.tool === "idp.remove_from_group") g.delete(String(call.args.group));
    if (call.tool === "idp.revoke_all") g.clear();
    this.groups.set(w, g);
    this.effects.push({ tool: call.tool, key: opts.idempotencyKey });
    if (opts.idempotencyKey) this.seen.add(opts.idempotencyKey);
    if (this.timeoutOnce.delete(call.tool))
      return { ok: false, error: "timeout", message: "timeout", latencyMs: 30000 };
    return { ok: true, data: {}, records: [], latencyMs: 1 };
  }
  dataVersion = () => "v";
}

const ev = (
  id: string,
  version: number,
  type: HrEventMessage["type"],
  profile: string[],
  previousProfile: string[] = [],
): HrEventMessage => ({
  eventId: id,
  workerId: "W9",
  version,
  type,
  managerId: "W1",
  profile,
  previousProfile,
});

async function deliverAll(agent: EventAgent, list: HrEventMessage[]) {
  let t = 0;
  for (const e of list) {
    t += 1;
    let ok = await agent.deliver(e, t);
    for (let i = 0; !ok && i < 5; i++) {
      t += 5;
      ok = await agent.deliver(e, t);
    }
  }
  await agent.tick(t + 1000);
}

describe("event agent", () => {
  const { actions } = loadRuntime();
  const hire = ev("e1", 1, "hire", ["app-slack", "app-jira"]);
  const move = ev("e2", 2, "job_change", ["app-slack", "app-figma"], ["app-slack", "app-jira"]);
  const leave = ev("e3", 3, "termination", []);

  it("with the ledger: duplicates do nothing, late versions are held, leavers keep no access", async () => {
    const gw = new FakeGateway();
    const agent = new EventAgent(gw, true, new MemoryEventStore(), 60, actions);
    await deliverAll(agent, [hire, leave, hire, move]);
    expect(gw.groups.get("W9")?.size ?? 0).toBe(0);
    expect(gw.effects.filter((e) => e.tool === "payroll.create_final_pay_request")).toHaveLength(1);
    expect(gw.effects.filter((e) => e.tool === "itsm.create_ticket")).toHaveLength(3);
  });

  it("without the ledger: the stale move re-grants access after the termination", async () => {
    const gw = new FakeGateway();
    const agent = new EventAgent(gw, false, new MemoryEventStore(), 60, actions);
    await deliverAll(agent, [hire, leave, hire, move]);
    expect(gw.groups.get("W9")?.size).toBeGreaterThan(0);
    expect(gw.effects.filter((e) => e.tool === "itsm.create_ticket").length).toBeGreaterThan(3);
  });

  it("a write that applied and then timed out is not applied twice", async () => {
    const gw = new FakeGateway();
    gw.timeoutOnce.add("payroll.create_final_pay_request");
    const agent = new EventAgent(gw, true, new MemoryEventStore(), 60, actions);
    await deliverAll(agent, [hire, move, leave]);
    expect(gw.effects.filter((e) => e.tool === "payroll.create_final_pay_request")).toHaveLength(1);

    const gw2 = new FakeGateway();
    gw2.timeoutOnce.add("payroll.create_final_pay_request");
    await deliverAll(new EventAgent(gw2, false, new MemoryEventStore(), 60, actions), [hire, move, leave]);
    expect(gw2.effects.filter((e) => e.tool === "payroll.create_final_pay_request")).toHaveLength(2);
  });
});
