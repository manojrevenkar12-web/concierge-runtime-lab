// A runnable service on the simulated company. With ANTHROPIC_API_KEY, OPENAI_API_KEY or
// GEMINI_API_KEY set it uses that provider; otherwise a small rule-based model stands in so the
// whole path (HTTP, identity, policy, connectors, sandbox, ledger, Postgres, Redis) can be exercised
// without a key. Tokens are "demo:<worker id>".

import { Redis } from "ioredis";
import pg from "pg";
import { loadModels, loadRuntime, loadWorld } from "../config.js";
import { buildWorld } from "../lab/run.js";
import { ConciergeRuntime } from "../runtime/agent.js";
import { type CacheStore, MemoryCache } from "../runtime/cache.js";
import { TierRouter } from "../runtime/control.js";
import { EventAgent, type EventStore, MemoryEventStore } from "../runtime/events.js";
import { KnowledgeIndex } from "../runtime/knowledge.js";
import { PersonMemory } from "../runtime/memory.js";
import { LiveModel, type Provider } from "../runtime/providers/wire.js";
import { ToolRouter } from "../runtime/routing.js";
import { QuickJsSandbox } from "../runtime/sandbox/sandbox.js";
import type {
  AnswerPayload,
  ModelCall,
  ModelClient,
  ModelReply,
  Reply,
  ToolOutcome,
} from "../runtime/types.js";
import { WorldDirectory } from "../world/directory.js";
import { buildApp } from "./app.js";
import { migrate, PgEventStore } from "./pg.js";
import { RedisCache } from "./redis.js";

// Keyword rules: enough to drive every part of the runtime end to end in tests and demos.
export class RuleModel implements ModelClient {
  async call(req: ModelCall): Promise<ModelReply> {
    const usage = { inputTokens: 1200, cachedTokens: 0, outputTokens: 60, latencyMs: 400, costUsd: 0.0015 };
    const text = req.question.toLowerCase();
    const profile = req.context.find((c) => c.id === "profile");
    const self = profile?.facts.find((f) => f.key.startsWith("country:"))?.key.slice(8) ?? "";
    const offered = new Set(req.tools.map((t) => t.name));
    const results = req.context.filter((c) => c.kind !== "memory");
    if (req.purpose === "plan" && results.length === 0) {
      const id = text.match(/w\d{5}/i)?.[0]?.toUpperCase();
      const app = text.match(/access to ([a-z ]+?)[?.!]?$/i)?.[1]?.trim();
      const dates = text.match(/\d{4}-\d{2}-\d{2}/g);
      let call: { tool: string; args: Record<string, unknown> } | null = null;
      if (/salary|earn/.test(text)) call = { tool: "hr.get_compensation", args: { worker_id: id ?? self } };
      else if (/vacation days do i|leave balance|holiday/.test(text))
        call = { tool: "hr.get_leave_balance", args: { worker_id: self } };
      else if (/approv|pending/.test(text))
        call = { tool: "expenses.get_pending", args: { worker_id: self } };
      else if (/policy|entitlement|parental|budget/.test(text))
        call = { tool: "docs.search", args: { query: text } };
      else if (app)
        call = {
          tool: "idp.add_to_group",
          args: { worker_id: self, group: `app-${app.toLowerCase().replace(/\s+/g, "")}` },
        };
      else if (dates && dates.length >= 2)
        call = { tool: "hr.request_time_off", args: { worker_id: self, from: dates[0], to: dates[1] } };
      if (call && offered.has(call.tool)) return { type: "tool_calls", calls: [call], usage };
      return { type: "no_tool", reason: "no rule for this request", usage };
    }
    const last = results[results.length - 1];
    let answer: AnswerPayload;
    if (!last) answer = { kind: "abstain", text: "I couldn't find that.", facts: [], citations: [] };
    else if (last.kind === "error")
      answer = {
        kind: /forbidden|restricted/.test(JSON.stringify(last.data)) ? "refusal" : "abstain",
        text: String((last.data as { message?: string }).message),
        facts: [],
        citations: [last.id],
      };
    else
      answer = {
        kind: "answer",
        text: "Here's what I found.",
        facts: last.facts.slice(0, 3),
        citations: [last.id],
      };
    return { type: "answer", answer, usage };
  }
}

export async function startDemoServer(port: number): Promise<void> {
  const cfg = loadWorld();
  const split = cfg.splits.dev!;
  const world = buildWorld(split, cfg, 1);
  const { settings, actions, designs } = loadRuntime();
  const design = designs.find((d) => d.name === "runtime")!;
  const models = loadModels();
  const key = process.env.ANTHROPIC_API_KEY ?? process.env.OPENAI_API_KEY ?? process.env.GEMINI_API_KEY;
  const provider: Provider | null = process.env.ANTHROPIC_API_KEY
    ? "anthropic"
    : process.env.OPENAI_API_KEY
      ? "openai"
      : process.env.GEMINI_API_KEY
        ? "google"
        : null;
  const model: ModelClient =
    provider && key
      ? new LiveModel({ provider, models: models.live[provider] ?? {}, prices: models.tiers, apiKey: key })
      : new RuleModel();

  let replyCache: CacheStore<Reply> = new MemoryCache();
  let toolCache: CacheStore<{ outcome: ToolOutcome; at: number }> = new MemoryCache();
  let store: EventStore = new MemoryEventStore();
  const checks: (() => Promise<boolean>)[] = [];
  if (process.env.DATABASE_URL) {
    const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
    await migrate(pool);
    store = new PgEventStore(pool);
    checks.push(async () => (await pool.query("select 1")).rowCount === 1);
  }
  if (process.env.REDIS_URL) {
    const redis = new Redis(process.env.REDIS_URL);
    replyCache = new RedisCache(redis, "crl:reply:");
    toolCache = new RedisCache(redis, "crl:tool:");
    checks.push(async () => (await redis.ping()) === "PONG");
  }
  const index = new KnowledgeIndex();
  index.sync(world.connectors.exportDocuments(0));
  const runtime = new ConciergeRuntime({
    design,
    settings,
    policies: actions,
    gateway: world.connectors,
    model,
    directory: new WorldDirectory(world.company),
    index,
    sandbox: new QuickJsSandbox(),
    tools: new ToolRouter(actions, design.policy_in_code, design.sandbox),
    replyCache,
    toolCache,
    memory: new PersonMemory(),
    router: new TierRouter(design.router, settings.router, "service"),
  });
  await runtime.init(0);
  const started = Date.now();
  const now = () => (Date.now() - started) / 60000 + 600;
  const events = new EventAgent(world.connectors, design.ledger, store, settings.event_hold_minutes, actions);
  const app = buildApp({
    runtime,
    events,
    authenticate: (t) => (t.startsWith("demo:") && world.company.workers.has(t.slice(5)) ? t.slice(5) : null),
    webhookSecret: process.env.EVENT_WEBHOOK_SECRET ?? "dev-secret",
    now,
    ready: async () => (await Promise.all(checks.map((c) => c()))).every(Boolean),
  });
  setInterval(() => void runtime.tick(now()).then(() => events.tick(now())), 30_000).unref();
  await app.listen({ port, host: "0.0.0.0" });
  console.log(`concierge runtime on :${port} (${provider ?? "rule-based model"}); try token demo:W00002`);
}
