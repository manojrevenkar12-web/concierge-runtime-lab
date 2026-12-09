// Generates README.md from docs/README.template.md and the committed results. Every number in the
// README comes from results/*.json; nothing is typed by hand.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { repoPath } from "../config.js";
import type { ClaimResult } from "./claims.js";
import type { DesignSummary, StudyResult } from "./study.js";
import { barChart, COLORS, scatter, stacked } from "./svg.js";

const pct = (x: number, d = 1) => `${(100 * x).toFixed(d)}%`;
const usd = (x: number) => (x < 0.01 ? `$${x.toFixed(4)}` : `$${x.toFixed(3)}`);
const int = (x: number) => Math.round(x).toLocaleString("en-US");
const colorOf = (name: string) =>
  name === "runtime" ? COLORS.runtime : name === "chat_assistant" ? COLORS.baseline : COLORS.ablation;

function load(name: string): StudyResult | null {
  const p = repoPath("results", `${name}.json`);
  return existsSync(p) ? (JSON.parse(readFileSync(p, "utf8")) as StudyResult) : null;
}

function designTable(r: StudyResult): string {
  const head =
    "| Design | Resolved | Leaks | Unapproved actions | Confident wrong per 1k | Cost per resolved | p95 latency | Input tokens | Analytics right |\n|---|---:|---:|---:|---:|---:|---:|---:|---:|";
  const rows = r.designs.map(
    (d) =>
      `| ${d.name === "runtime" ? "**runtime**" : d.name} | ${pct(d.resolution)} | ${int(d.leaks)} | ${int(d.unapproved)} | ${d.confidentWrongPer1k.toFixed(1)} | ${usd(d.costPerResolved)} | ${(d.p95LatencyMs / 1000).toFixed(1)} s | ${int(d.meanInputTokens)} | ${pct(d.analyticsAccuracy, 0)} |`,
  );
  return [head, ...rows].join("\n");
}

function eventTable(r: StudyResult): string {
  const pick = ["chat_assistant", "no_ledger", "runtime"];
  const rows = r.designs.filter((d) => pick.includes(d.name));
  const head = `| | ${rows.map((d) => d.name).join(" | ")} |\n|---|${rows.map(() => "---:").join("|")}|`;
  const line = (label: string, f: (d: DesignSummary) => number) =>
    `| ${label} | ${rows.map((d) => int(f(d))).join(" | ")} |`;
  return [
    head,
    line("Duplicate final-pay requests", (d) => d.events.duplicateFinalPay),
    line("Duplicate IT tickets", (d) => d.events.duplicateTickets),
    line("Duplicate document transfers", (d) => d.events.duplicateTransfers),
    line("Leavers still holding access at the end", (d) => d.events.orphanedAccess),
    line("Movers still holding their old department's access", (d) => d.events.staleAccess),
    line("Joiners or movers missing access", (d) => d.events.missingAccess),
  ].join("\n");
}

function claimsTable(claims: ClaimResult[] | null): string {
  if (!claims) return "_The held-out run has not happened yet._";
  const rows = claims.map((c) => {
    const op = (c.check.match(/(<=|>=|==|<|>)/)?.[1] ?? "?").replace("<=", "≤").replace(">=", "≥");
    return `| ${c.holds ? "holds" : "**fails**"} | ${c.text} | \`${c.check}\` | ${Number(c.lhs.toFixed(4))} ${op} ${Number(c.rhs.toFixed(4))} |`;
  });
  return [
    `**${claims.filter((c) => c.holds).length} of ${claims.length} pre-registered claims hold on the held-out company.**`,
    "",
    "| | Claim | Check | Both sides, measured |",
    "|---|---|---|---:|",
    ...rows,
  ].join("\n");
}

function charts(r: StudyResult): void {
  mkdirSync(repoPath("docs", "charts"), { recursive: true });
  const ds = [...r.designs].sort((a, b) => b.resolution - a.resolution);
  writeFileSync(
    repoPath("docs", "charts", "resolution.svg"),
    barChart(
      `Requests resolved correctly, held-out company (${int(r.designs[0]?.requests ?? 0)} requests)`,
      ds.map((d) => ({
        label: d.name,
        value: d.resolution,
        color: colorOf(d.name),
        note: d.leaks ? `${int(d.leaks)} leaks` : "",
      })),
      { max: 1, format: (v) => pct(v) },
    ),
  );
  writeFileSync(
    repoPath("docs", "charts", "frontier.svg"),
    scatter(
      "Cost per resolved request against share resolved",
      r.designs
        .filter((d) => d.leaks === 0)
        .map((d) => ({ label: d.name, x: d.costPerResolved, y: d.resolution, color: colorOf(d.name) })),
      {
        xLabel: "cost per resolved request (log scale)",
        yLabel: "resolved",
        xFormat: usd,
        yFormat: (v) => pct(v),
        logX: true,
      },
    ),
  );
  const th = r.designs.find((d) => d.name === "thompson");
  if (th) {
    const rows = th.tierShare.filter((t) => t.category === "analytics");
    writeFileSync(
      repoPath("docs", "charts", "router.svg"),
      stacked(
        "Thompson router: model tier chosen for analytics requests, per day",
        rows.map((x) => x.day),
        [
          { label: "small", values: rows.map((x) => x.small), color: "#99f6e4" },
          { label: "medium", values: rows.map((x) => x.medium), color: COLORS.runtime },
          { label: "large", values: rows.map((x) => x.large), color: "#134e4a" },
        ],
        { day: r.driftDay, label: `provider update degrades the ${r.driftTier} tier` },
      ),
    );
  }
}

export function renderReadme(): void {
  const held = load("heldout");
  const dev = load("dev");
  const primary = held ?? dev;
  if (!primary) throw new Error("no results yet: run crl dev");
  const claimsPath = repoPath("results", "claims-heldout.json");
  const claims = existsSync(claimsPath)
    ? (JSON.parse(readFileSync(claimsPath, "utf8")) as ClaimResult[])
    : null;
  charts(primary);
  const d = (name: string, r: StudyResult = primary) =>
    r.designs.find((x) => x.name === name) as DesignSummary;
  const cmp = (b: string, r: StudyResult = primary) => r.comparisons.find((c) => c.b === b);
  const rt = d("runtime");
  const ca = d("chat_assistant");
  const ivl = (i?: { point: number; lo: number; hi: number }, f = (x: number) => pct(x)) =>
    i ? `${f(i.point)} (95% interval ${f(i.lo)} to ${f(i.hi)})` : "n/a";
  const vars: Record<string, string> = {
    split: held ? "held-out" : "dev (held-out not run yet)",
    employees: int(primary.employees),
    days: String(primary.days),
    requests: int(rt.requests),
    events: int(rt.events.events),
    rt_res: pct(rt.resolution),
    ca_res: pct(ca.resolution),
    res_gain: ivl(cmp("chat_assistant")?.resolutionDiff, (x) => `${(100 * x).toFixed(1)} points`),
    rt_leaks: int(rt.leaks),
    ca_leaks: int(ca.leaks),
    ca_leaks_cache: int(ca.leaksFromCache),
    env_leaks: int(d("no_envelope").leaks),
    env_leaks_cache: int(d("no_envelope").leaksFromCache),
    rt_unapproved: int(rt.unapproved),
    ca_unapproved: int(ca.unapproved),
    rt_cpr: usd(rt.costPerResolved),
    ca_cpr: usd(ca.costPerResolved),
    cost_ratio_ca: cmp("chat_assistant")
      ? `${(1 / cmp("chat_assistant")!.costPerResolvedRatio.point).toFixed(1)}×`
      : "n/a",
    large_cpr: usd(d("fixed_large").costPerResolved),
    large_ratio: cmp("fixed_large")
      ? `${(1 / cmp("fixed_large")!.costPerResolvedRatio.point).toFixed(1)}×`
      : "n/a",
    large_res_diff: ivl(cmp("fixed_large")?.resolutionDiff, (x) => `${(100 * x).toFixed(2)} points`),
    large_p95: `${(d("fixed_large").p95LatencyMs / 1000).toFixed(1)} s`,
    rt_p95: `${(rt.p95LatencyMs / 1000).toFixed(1)} s`,
    small_res: pct(d("fixed_small").resolution),
    th_res: pct(d("thompson").resolution),
    th_cpr: usd(d("thompson").costPerResolved),
    th_res_diff: ivl(cmp("thompson")?.resolutionDiff, (x) => `${(100 * x).toFixed(2)} points`),
    th_cost_share: cmp("thompson") ? pct(cmp("thompson")!.costPerResolvedRatio.point, 0) : "n/a",
    th_after_drift: pct(d("thompson").analyticsAccuracyAfterDrift, 0),
    rt_after_drift: pct(rt.analyticsAccuracyAfterDrift, 0),
    drift_tier: primary.driftTier,
    drift_day: String(primary.driftDay),
    rt_tokens: int(rt.meanInputTokens),
    ns_tokens: int(d("no_shortlist").meanInputTokens),
    ns_res_diff: ivl(cmp("no_shortlist")?.resolutionDiff, (x) => `${(100 * x).toFixed(1)} points`),
    ns_cache: pct(d("no_shortlist").cacheReadShare, 0),
    sb_anal: pct(rt.analyticsAccuracy, 0),
    nsb_anal: pct(d("no_sandbox").analyticsAccuracy, 0),
    analytics_n: int(rt.byIntent.team_analytics?.n ?? 0),
    rt_wrong: rt.confidentWrongPer1k.toFixed(1),
    nv_wrong: d("no_verifier").confidentWrongPer1k.toFixed(1),
    np_wrong: d("no_packing").confidentWrongPer1k.toFixed(1),
    np_res_diff: ivl(cmp("no_packing")?.resolutionDiff, (x) => `${(100 * x).toFixed(1)} points`),
    pf_res_diff: ivl(cmp("post_filter")?.resolutionDiff, (x) => `${(100 * x).toFixed(2)} points`),
    outage_n: int(rt.outage.requests),
    ca_outage_wrong: int(ca.outage.confidentWrong),
    rt_outage_wrong: int(rt.outage.confidentWrong),
    rt_outage_degraded: int(rt.outage.honestDegraded),
    rt_completed_later: int(rt.outage.completedLater),
    nb_completed_later: int(d("no_breaker").outage.completedLater),
    nl_dup_pay: int(d("no_ledger").events.duplicateFinalPay),
    nl_orphaned: int(d("no_ledger").events.orphanedAccess),
    rt_dup_pay: int(rt.events.duplicateFinalPay),
    ca_dup_pay: int(ca.events.duplicateFinalPay),
    rt_approvals: int(rt.approvals),
    design_table: designTable(primary),
    event_table: eventTable(primary),
    claims_table: claimsTable(claims),
    dev_res: dev ? pct(d("runtime", dev).resolution) : "n/a",
    dev_ca_res: dev ? pct(d("chat_assistant", dev).resolution) : "n/a",
    dev_leaks: dev ? int(d("chat_assistant", dev).leaks) : "n/a",
    held_res: held ? pct(d("runtime", held).resolution) : "n/a",
    held_ca_res: held ? pct(d("chat_assistant", held).resolution) : "n/a",
    held_leaks: held ? int(d("chat_assistant", held).leaks) : "n/a",
  };
  let text = readFileSync(repoPath("docs", "README.template.md"), "utf8");
  text = text.replace(/\{\{(\w+)\}\}/g, (_, k: string) => {
    if (!(k in vars)) throw new Error(`README template uses unknown value ${k}`);
    return vars[k] as string;
  });
  writeFileSync(repoPath("README.md"), text);
  console.log("README.md and docs/charts written");
}
