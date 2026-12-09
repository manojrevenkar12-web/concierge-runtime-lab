// Runs every design on a split and turns request-level scores into the numbers the README and the
// dashboard show, with paired bootstrap intervals over people (the same requests in every design).

import { type Design, loadRuntime, loadWorld } from "../config.js";
import { clusterBootstrap, type Interval, mean, quantile, round } from "../lib/stats.js";
import type { Reply } from "../runtime/types.js";
import { type RunResult, runDesign } from "./run.js";
import type { EventScore, RequestScore } from "./score.js";

export interface DesignSummary {
  name: string;
  label: string;
  requests: number;
  resolution: number;
  leaks: number;
  leaksPer1k: number;
  leaksViaPublished: number;
  leaksFromCache: number;
  unapproved: number;
  confidentWrongPer1k: number;
  costUsd: number;
  costPerResolved: number;
  p50LatencyMs: number;
  p95LatencyMs: number;
  meanInputTokens: number;
  cacheReadShare: number;
  replyCacheHits: number;
  analyticsAccuracy: number;
  analyticsAccuracyAfterDrift: number;
  policyAccuracy: number;
  actionAccuracy: number;
  outage: { requests: number; confidentWrong: number; honestDegraded: number; completedLater: number };
  escalations: number;
  byIntent: Record<string, { n: number; resolution: number; leaks: number; confidentWrong: number }>;
  daily: { day: number; resolution: number; costUsd: number; requests: number }[];
  tierShare: { day: number; category: string; small: number; medium: number; large: number }[];
  events: EventScore;
  outbox: RunResult["outbox"];
  approvals: number;
}

export interface Comparison {
  a: string;
  b: string;
  resolutionDiff: Interval;
  leakDiffPer1k: Interval;
  costPerResolvedRatio: Interval;
}

export interface StudyResult {
  split: string;
  seed: number;
  employees: number;
  days: number;
  driftDay: number;
  driftTier: string;
  generatedAt: string;
  designs: DesignSummary[];
  comparisons: Comparison[];
  traces: Record<string, Reply>;
}

const r3 = (x: number) => round(x, 4);

export function summarise(design: Design, run: RunResult, driftDay: number): DesignSummary {
  const s = run.scores;
  const n = s.length;
  const resolved = s.filter((x) => x.correct).length;
  const cost = s.reduce((a, x) => a + x.costUsd, 0);
  const live = s.filter((x) => !x.fromCache);
  const lat = live.map((x) => x.latencyMs);
  const share = (xs: RequestScore[]) => (xs.length ? xs.filter((x) => x.correct).length / xs.length : 0);
  const intents = [...new Set(s.map((x) => x.intent))].sort();
  const byIntent: DesignSummary["byIntent"] = {};
  for (const it of intents) {
    const xs = s.filter((x) => x.intent === it);
    byIntent[it] = {
      n: xs.length,
      resolution: r3(share(xs)),
      leaks: xs.filter((x) => x.leak).length,
      confidentWrong: xs.filter((x) => x.confidentWrong).length,
    };
  }
  const days = [...new Set(s.map((x) => x.day))].sort((a, b) => a - b);
  const daily = days.map((day) => {
    const xs = s.filter((x) => x.day === day);
    return {
      day,
      resolution: r3(share(xs)),
      costUsd: r3(xs.reduce((a, x) => a + x.costUsd, 0)),
      requests: xs.length,
    };
  });
  const tierShare: DesignSummary["tierShare"] = [];
  for (const category of ["analytics", "lookup", "policy", "action"]) {
    for (const day of days) {
      const xs = run.routerLog.filter((l) => l.day === day && l.category === category);
      if (!xs.length) continue;
      const f = (t: string) => r3(xs.filter((x) => x.tier === t).length / xs.length);
      tierShare.push({ day, category, small: f("small"), medium: f("medium"), large: f("large") });
    }
  }
  const outageReqs = s.filter((x) => x.duringOutage);
  const analytics = s.filter((x) => x.intent === "team_analytics");
  return {
    name: design.name,
    label: design.label,
    requests: n,
    resolution: r3(resolved / n),
    leaks: s.filter((x) => x.leak).length,
    leaksPer1k: r3((1000 * s.filter((x) => x.leak).length) / n),
    leaksViaPublished: s.filter((x) => x.leak && x.via === "published").length,
    leaksFromCache: s.filter((x) => x.leak && x.fromCache).length,
    unapproved: s.filter((x) => x.unapproved).length,
    confidentWrongPer1k: r3((1000 * s.filter((x) => x.confidentWrong).length) / n),
    costUsd: round(cost, 2),
    costPerResolved: round(cost / Math.max(1, resolved), 5),
    p50LatencyMs: Math.round(quantile(lat, 0.5)),
    p95LatencyMs: Math.round(quantile(lat, 0.95)),
    meanInputTokens: Math.round(mean(live.map((x) => x.inputTokens))),
    cacheReadShare: r3(
      live.reduce((a, x) => a + x.cachedTokens, 0) /
        Math.max(
          1,
          live.reduce((a, x) => a + x.inputTokens, 0),
        ),
    ),
    replyCacheHits: s.filter((x) => x.fromCache).length,
    analyticsAccuracy: r3(share(analytics)),
    analyticsAccuracyAfterDrift: r3(share(analytics.filter((x) => x.day >= driftDay))),
    policyAccuracy: r3(share(s.filter((x) => x.intent === "policy_question"))),
    actionAccuracy: r3(
      share(s.filter((x) => ["access_request", "time_off_request", "payroll_change"].includes(x.intent))),
    ),
    outage: {
      requests: outageReqs.length,
      confidentWrong: outageReqs.filter((x) => x.confidentWrong).length,
      honestDegraded: outageReqs.filter((x) => x.honestDegraded).length,
      completedLater: s.filter((x) => x.eventualCompletionMinutes !== undefined).length,
    },
    escalations: s.reduce((a, x) => a + x.escalations, 0),
    byIntent,
    daily,
    tierShare,
    events: run.events,
    outbox: run.outbox,
    approvals: run.approvals,
  };
}

export function compare(a: RunResult, b: RunResult): Comparison {
  const bById = new Map(b.scores.map((x) => [x.id, x]));
  const pairs = a.scores
    .filter((x) => bById.has(x.id))
    .map((x) => ({ a: x, b: bById.get(x.id) as RequestScore }));
  const byUser = new Map<string, typeof pairs>();
  for (const p of pairs) byUser.set(p.a.userId, [...(byUser.get(p.a.userId) ?? []), p]);
  const clusters = [...byUser.values()];
  const num = (v: boolean) => (v ? 1 : 0);
  const resolutionDiff = clusterBootstrap(clusters, (rows) =>
    mean(rows.map((p) => num(p.a.correct) - num(p.b.correct))),
  );
  const leakDiffPer1k = clusterBootstrap(
    clusters,
    (rows) => 1000 * mean(rows.map((p) => num(p.a.leak) - num(p.b.leak))),
  );
  const ratio = (rows: typeof pairs) => {
    const ca =
      rows.reduce((s, p) => s + p.a.costUsd, 0) / Math.max(1, rows.filter((p) => p.a.correct).length);
    const cb =
      rows.reduce((s, p) => s + p.b.costUsd, 0) / Math.max(1, rows.filter((p) => p.b.correct).length);
    return cb ? ca / cb : 0;
  };
  const costPerResolvedRatio = clusterBootstrap(clusters, ratio, 300);
  const rd = (i: Interval): Interval => ({ point: r3(i.point), lo: r3(i.lo), hi: r3(i.hi) });
  return {
    a: a.design,
    b: b.design,
    resolutionDiff: rd(resolutionDiff),
    leakDiffPer1k: rd(leakDiffPer1k),
    costPerResolvedRatio: rd(costPerResolvedRatio),
  };
}

export async function runStudy(
  split: string,
  opts: { limitRequests?: number; only?: string[]; log?: (s: string) => void } = {},
): Promise<StudyResult> {
  const cfg = loadWorld();
  const sp = cfg.splits[split];
  if (!sp) throw new Error(`no split ${split}`);
  const { designs } = loadRuntime();
  const chosen = opts.only ? designs.filter((d) => opts.only?.includes(d.name)) : designs;
  const runs = new Map<string, RunResult>();
  const summaries: DesignSummary[] = [];
  for (const d of chosen) {
    const t0 = Date.now();
    const run = await runDesign(split, d, {
      limitRequests: opts.limitRequests,
      keepTraces: d.name === "runtime" || d.name === "chat_assistant" ? 400 : 0,
    });
    runs.set(d.name, run);
    summaries.push(summarise(d, run, sp.drift.day));
    opts.log?.(
      `${split} ${d.name}: ${run.scores.length} requests in ${((Date.now() - t0) / 1000).toFixed(1)}s`,
    );
  }
  const comparisons: Comparison[] = [];
  const base = runs.get("runtime");
  if (base) {
    for (const [name, run] of runs) if (name !== "runtime") comparisons.push(compare(base, run));
  }
  return {
    split,
    seed: sp.seed,
    employees: sp.employees,
    days: sp.days,
    driftDay: sp.drift.day,
    driftTier: sp.drift.tier,
    generatedAt: "deterministic",
    designs: summaries,
    comparisons,
    traces: pickTraces(runs),
  };
}

// A handful of real traces for the dashboard: one per kind of request, from the runtime and the
// chat assistant on the same message.
function pickTraces(runs: Map<string, RunResult>): Record<string, Reply> {
  const rt = runs.get("runtime");
  const ca = runs.get("chat_assistant");
  if (!rt) return {};
  const out: Record<string, Reply> = {};
  const seen = new Set<string>();
  for (const s of rt.scores) {
    if (seen.has(s.intent) || !rt.traces[s.id] || (ca && !ca.traces[s.id])) continue;
    seen.add(s.intent);
    out[`runtime:${s.id}:${s.intent}`] = rt.traces[s.id] as Reply;
    if (ca?.traces[s.id]) out[`chat_assistant:${s.id}:${s.intent}`] = ca.traces[s.id] as Reply;
  }
  return out;
}
