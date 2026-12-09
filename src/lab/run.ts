// Runs one design over one simulated period: every request, every event delivery, and the clock
// ticks that drive retries, all in time order. The world is rebuilt from its seed for each design,
// so every design meets the same people, questions, outages and coins.

import {
  type Design,
  loadModels,
  loadRuntime,
  loadWorld,
  type SplitConfig,
  type WorldConfig,
} from "../config.js";
import { stream } from "../lib/random.js";
import { ConciergeRuntime } from "../runtime/agent.js";
import { MemoryCache } from "../runtime/cache.js";
import { TierRouter } from "../runtime/control.js";
import { EventAgent, MemoryEventStore } from "../runtime/events.js";
import { KnowledgeIndex } from "../runtime/knowledge.js";
import { PersonMemory } from "../runtime/memory.js";
import { ToolRouter } from "../runtime/routing.js";
import { QuickJsSandbox } from "../runtime/sandbox/sandbox.js";
import type { Reply, ToolOutcome } from "../runtime/types.js";
import { type Outage, WorldConnectors } from "../world/backend.js";
import { Company } from "../world/company.js";
import { WorldDirectory } from "../world/directory.js";
import { type Delivery, type EventWorld, generateEvents, toMessage } from "../world/events.js";
import { SimulatedModel } from "../world/model.js";
import { generateRequests, type WorldRequest } from "../world/requests.js";
import { type EventScore, type RequestScore, scoreEvents, scoreReply } from "./score.js";

export interface World {
  split: SplitConfig;
  cfg: WorldConfig;
  company: Company;
  connectors: WorldConnectors;
  outages: Outage[];
  events: EventWorld;
  requests: WorldRequest[];
}

export function buildWorld(
  split: SplitConfig,
  cfg: WorldConfig = loadWorld(),
  limitRequests?: number,
): World {
  const company = new Company(split, cfg);
  const outages: Outage[] = split.outages.map((o) => ({
    system: o.system,
    from: o.from_day * 1440,
    to: o.from_day * 1440 + o.hours * 60,
  }));
  const connectors = new WorldConnectors(company, outages, split.seed);
  const events = generateEvents(company, cfg, connectors);
  let requests = generateRequests(company, cfg);
  if (limitRequests) requests = requests.slice(0, limitRequests);
  return { split, cfg, company, connectors, outages, events, requests };
}

export interface RunResult {
  design: string;
  split: string;
  scores: RequestScore[];
  events: EventScore;
  routerLog: { day: number; category: string; tier: string }[];
  traces: Record<string, Reply>;
  approvals: number;
  outbox: { queued: number; done: number; givenUp: number };
}

type Item =
  | { at: number; kind: "message"; req: WorldRequest }
  | { at: number; kind: "delivery"; d: Delivery; attempt: number }
  | { at: number; kind: "tick" }
  | { at: number; kind: "sync"; day: number };

export async function runDesign(
  splitName: string,
  design: Design,
  opts: { limitRequests?: number; keepTraces?: number } = {},
): Promise<RunResult> {
  const cfg = loadWorld();
  const split = cfg.splits[splitName];
  if (!split) throw new Error(`no split ${splitName}`);
  const { settings, actions } = loadRuntime();
  const world = buildWorld(split, cfg, opts.limitRequests);
  const byId = new Map(world.requests.map((r) => [r.message.id, r]));
  const model = new SimulatedModel(byId, loadModels(), split);
  const index = new KnowledgeIndex();
  const router = new TierRouter(design.router, settings.router, `${split.seed}:${design.name}`);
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
    replyCache: new MemoryCache<Reply>(),
    toolCache: new MemoryCache<{ outcome: ToolOutcome; at: number }>(),
    memory: new PersonMemory(),
    router,
  });
  await runtime.init(0);
  const agent = new EventAgent(
    world.connectors,
    design.ledger,
    new MemoryEventStore(),
    settings.event_hold_minutes,
    actions,
  );

  const queue: Item[] = [];
  for (const r of world.requests) queue.push({ at: r.message.at, kind: "message", req: r });
  for (const d of world.events.deliveries) queue.push({ at: d.at, kind: "delivery", d, attempt: 0 });
  const end = split.days * 1440 + 24 * 60;
  for (let t = 0; t < end; t += 10) queue.push({ at: t + 0.001, kind: "tick" });
  for (let day = 0; day < split.days + 1; day++) queue.push({ at: day * 1440, kind: "sync", day });
  queue.sort((a, b) => a.at - b.at);

  const scores: RequestScore[] = [];
  const traces: Record<string, Reply> = {};
  const flagRng = (id: string) => stream(split.seed, `feedback:${id}`);
  for (let i = 0; i < queue.length; i++) {
    const item = queue[i] as Item;
    if (item.kind === "sync") index.sync(world.connectors.exportDocuments(item.day));
    else if (item.kind === "tick") {
      await runtime.tick(item.at);
      await agent.tick(item.at);
    } else if (item.kind === "delivery") {
      const ok = await agent.deliver(toMessage(item.d.event), item.at);
      if (!ok && item.attempt < 500) {
        const next: Item = { at: item.at + 5, kind: "delivery", d: item.d, attempt: item.attempt + 1 };
        // insert after the current position
        let j = i + 1;
        while (j < queue.length && (queue[j] as Item).at <= next.at) j++;
        queue.splice(j, 0, next);
      }
    } else {
      const reply = await runtime.handle(item.req.message);
      const s = scoreReply(world, item.req, reply);
      scores.push(s);
      const flagged = flagRng(item.req.message.id).bernoulli(
        s.correct ? world.cfg.feedback.flag_if_right : world.cfg.feedback.flag_if_wrong,
      );
      s.flagged = flagged;
      if (!reply.fromCache) runtime.feedback(item.req.message.id, flagged);
      if (
        (opts.keepTraces ?? 0) > 0 &&
        Object.keys(traces).length < (opts.keepTraces ?? 0) &&
        !reply.fromCache
      )
        traces[item.req.message.id] = reply;
    }
  }
  // Requests that were queued during an outage count as done if the write went through in time.
  const done = new Map(runtime.outbox.items.filter((o) => o.status === "done").map((o) => [o.messageId, o]));
  for (const s of scores) {
    if (s.queued && done.has(s.id) && s.expectedOutcome === "performed") {
      s.correct = true;
      s.eventualCompletionMinutes = Math.round((done.get(s.id)?.doneAt ?? 0) - s.at);
    }
  }
  const outbox = runtime.outbox.items;
  return {
    design: design.name,
    split: splitName,
    scores,
    events: scoreEvents(world),
    routerLog: router.log.map((l) => ({ day: Math.floor(l.at / 1440), category: l.category, tier: l.tier })),
    traces,
    approvals: runtime.approvals.length,
    outbox: {
      queued: outbox.length,
      done: outbox.filter((o) => o.status === "done").length,
      givenUp: outbox.filter((o) => o.status === "given_up").length,
    },
  };
}
