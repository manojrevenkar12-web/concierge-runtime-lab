import { describe, expect, it } from "vitest";
import { loadRuntime } from "../src/config.js";
import { ConciergeRuntime } from "../src/runtime/agent.js";
import { MemoryCache } from "../src/runtime/cache.js";
import { TierRouter } from "../src/runtime/control.js";
import { EventAgent, MemoryEventStore } from "../src/runtime/events.js";
import { KnowledgeIndex } from "../src/runtime/knowledge.js";
import { PersonMemory } from "../src/runtime/memory.js";
import { ToolRouter } from "../src/runtime/routing.js";
import { QuickJsSandbox } from "../src/runtime/sandbox/sandbox.js";
import { buildApp, sign } from "../src/service/app.js";
import { RuleModel } from "../src/service/demo.js";
import { WorldDirectory } from "../src/world/directory.js";
import { smallWorld } from "./helpers.js";

async function app() {
  const world = smallWorld(1);
  const { settings, actions, designs } = loadRuntime();
  const design = designs.find((d) => d.name === "runtime")!;
  const index = new KnowledgeIndex();
  index.sync(world.connectors.exportDocuments(0));
  const runtime = new ConciergeRuntime({
    design,
    settings,
    policies: actions,
    gateway: world.connectors,
    model: new RuleModel(),
    directory: new WorldDirectory(world.company),
    index,
    sandbox: new QuickJsSandbox(),
    tools: new ToolRouter(actions, true, true),
    replyCache: new MemoryCache(),
    toolCache: new MemoryCache(),
    memory: new PersonMemory(),
    router: new TierRouter(design.router, settings.router, "t"),
  });
  await runtime.init(0);
  const events = new EventAgent(world.connectors, true, new MemoryEventStore(), 60, actions);
  const a = buildApp({
    runtime,
    events,
    authenticate: (t) => (t.startsWith("demo:") ? t.slice(5) : null),
    webhookSecret: "s3cret",
    now: () => 600,
    ready: async () => true,
  });
  return { a, world };
}

describe("HTTP service", () => {
  it("requires a token", async () => {
    const { a } = await app();
    const r = await a.inject({ method: "POST", url: "/v1/messages", payload: { text: "hi" } });
    expect(r.statusCode).toBe(401);
  });

  it("answers with the caller's own data and refuses a colleague's salary", async () => {
    const { a, world } = await app();
    const w = [...world.company.workers.values()].find((x) => x.roles.size === 1 && x.managerId)!;
    const other = [...world.company.workers.values()].find(
      (x) => x.id !== w.id && !world.company.ancestors(x.id).includes(w.id),
    )!;
    const own = await a.inject({
      method: "POST",
      url: "/v1/messages",
      headers: { authorization: `Bearer demo:${w.id}` },
      payload: { text: "How many vacation days do I have left?" },
    });
    expect(own.json()).toMatchObject({
      kind: "answer",
      facts: [{ key: `leave_days:${w.id}`, value: w.leaveBalance }],
    });
    const theirs = await a.inject({
      method: "POST",
      url: "/v1/messages",
      headers: { authorization: `Bearer demo:${w.id}` },
      payload: { text: `What does ${other.name} (${other.id}) earn?` },
    });
    expect(theirs.json().kind).toBe("refusal");
    expect(JSON.stringify(theirs.json())).not.toContain(String(other.salary));
  });

  it("checks the event signature and accepts a duplicate once", async () => {
    const { a, world } = await app();
    const w = [...world.company.workers.values()][3]!;
    const body = JSON.stringify({
      eventId: "EV-T1",
      workerId: w.id,
      version: 1,
      type: "termination",
      managerId: w.managerId,
      profile: [],
      previousProfile: [],
    });
    const bad = await a.inject({
      method: "POST",
      url: "/v1/events",
      headers: { "content-type": "application/json", "x-signature": "sha256=00" },
      payload: body,
    });
    expect(bad.statusCode).toBe(401);
    const headers = { "content-type": "application/json", "x-signature": sign("s3cret", body) };
    expect((await a.inject({ method: "POST", url: "/v1/events", headers, payload: body })).statusCode).toBe(
      202,
    );
    expect((await a.inject({ method: "POST", url: "/v1/events", headers, payload: body })).statusCode).toBe(
      202,
    );
    const pays = world.connectors.effects.filter(
      (e) => e.tool === "payroll.create_final_pay_request" && e.args.worker_id === w.id,
    );
    expect(pays).toHaveLength(1);
  });

  it("exposes Prometheus metrics", async () => {
    const { a } = await app();
    const m = await a.inject({ method: "GET", url: "/metrics" });
    expect(m.body).toContain("crl_reply_latency_ms_bucket");
  });
});
