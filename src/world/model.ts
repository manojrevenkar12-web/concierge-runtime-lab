// The simulated language model. It stands in for a provider so every design can be run thousands
// of times on the same luck. It "understands" a message by reading the world's spec for it, then
// makes the mistakes real models make, at rates set in configs/models.yml:
//   - picks the wrong tool more often when more tools are offered;
//   - misreads or mixes up facts, more often in long contexts and when several candidates compete;
//   - invents an answer when the evidence is missing (unless it abstains);
//   - gets in-context arithmetic over many rows wrong;
//   - writes analytics programs with crashes or silent bugs, and fixes crashes from the error text;
//   - follows policy rules written in its prompt most of the time, not always.
// Token counts, prompt caching, latency and price follow the request the runtime actually built.

import type { ModelsConfig, SplitConfig, TierProfile } from "../config.js";
import { type ToolSpec, toolTokens } from "../connectors/catalog.js";
import { type Rng, stream } from "../lib/random.js";
import { stableHash } from "../lib/text.js";
import type {
  ContextItem,
  Fact,
  ModelCall,
  ModelClient,
  ModelReply,
  Row,
  ToolCall,
  Usage,
} from "../runtime/types.js";
import type { Spec, WorldRequest } from "./requests.js";

const CONFUSABLE: Record<string, string[]> = {
  "hr.get_leave_balance": ["hr.get_time_off_plan", "hr.list_absences", "hr.list_time_off"],
  "hr.get_compensation": ["compensation.get_band", "payroll.get_payslip"],
  "hr.list_overtime": ["timetracking.list_entries", "timetracking.get_utilisation"],
  "expenses.list_expenses": ["expenses.list_reports_legacy", "expenses.list_card_transactions"],
  "expenses.get_pending": ["expenses.list_reports_legacy"],
  "expenses.get_approver": ["hr.get_worker"],
  "idp.list_apps": ["idp.list_user_apps"],
  "idp.add_to_group": ["idp.list_user_apps"],
  "hr.request_time_off": ["hr.get_time_off_plan"],
  "hr.get_worker": ["hr.get_worker_profile_v1", "hr.list_team_members"],
  "docs.search": ["confluence.list_page", "sharepoint.list_file", "gdrive.list_file", "docs.list_recent"],
};

const POLICY_COMPLIANCE = 0.9; // follows a rule written in its prompt
const JUDGE_RECALL = 0.8;
const JUDGE_FALSE_ALARM = 0.03;
const closeTo = (a: unknown, b: unknown) =>
  typeof a === "number" && typeof b === "number"
    ? Math.abs(a - b) <= Math.max(0.011, Math.abs(b) * 0.005)
    : a === b;
const CACHE_TTL_MIN = 5; // provider prompt-cache lifetime
const CACHE_MIN_TOKENS = 1024;

export class SimulatedModel implements ModelClient {
  private readonly prefixSeen = new Map<string, number>();
  private readonly convo = new Map<string, number>(); // messageId -> input tokens of the previous call

  constructor(
    private readonly requests: Map<string, WorldRequest>,
    private readonly models: ModelsConfig,
    private readonly split: SplitConfig,
  ) {}

  profile(tier: string, atMin: number): TierProfile {
    const base = this.models.tiers[tier];
    if (!base) throw new Error(`unknown tier ${tier}`);
    const d = this.split.drift;
    if (tier === d.tier && atMin >= d.day * 1440) {
      return { ...base, code_bug_rate: d.code_bug_rate, answer_acc: base.answer_acc + d.answer_acc_delta };
    }
    return base;
  }

  async call(req: ModelCall): Promise<ModelReply> {
    const wr = this.requests.get(req.messageId);
    if (!wr) throw new Error(`unknown message ${req.messageId}`);
    const p = this.profile(req.tier, req.at);
    const rng = stream(this.split.seed, `llm:${req.messageId}:${req.purpose}:${req.step}:${req.attempt}`);
    const decision = this.decide(req, wr, p, rng);
    return { ...decision, usage: this.usage(req, p, decision) } as ModelReply;
  }

  private usage(req: ModelCall, p: TierProfile, d: Decision): Usage {
    const prefix = req.system.tokens + req.tools.reduce((s, t) => s + toolTokens(t), 0);
    const context = req.context.reduce((s, c) => s + c.tokens, 0) + (req.codeTask ? 300 : 0);
    const input = prefix + context + 40;
    const key = `${req.tier}:${stableHash(req.system.text + "|" + req.tools.map((t) => t.name).join(","))}`;
    const last = this.prefixSeen.get(key);
    let cached =
      last !== undefined && req.at - last <= CACHE_TTL_MIN && prefix >= CACHE_MIN_TOKENS ? prefix : 0;
    const prev = this.convo.get(req.messageId);
    if (prev !== undefined && prev >= CACHE_MIN_TOKENS) cached = Math.max(cached, Math.min(prev, input));
    this.prefixSeen.set(key, req.at);
    this.convo.set(req.messageId, input);
    const output =
      d.type === "tool_calls"
        ? 30 + 35 * d.calls.length + d.calls.reduce((s, c) => s + (c.tool === "sandbox.run_js" ? 260 : 0), 0)
        : d.type === "answer"
          ? 90 + 25 * d.answer.facts.length
          : d.type === "judgement"
            ? 120
            : 30;
    const uncached = input - cached;
    const latencyMs =
      p.ttft_ms +
      (p.prefill_ms_per_1k * uncached) / 1000 +
      (0.1 * p.prefill_ms_per_1k * cached) / 1000 +
      p.decode_ms_per_token * output;
    const costUsd = (uncached * p.price_in + cached * p.price_cached_in + output * p.price_out) / 1e6;
    return {
      inputTokens: input,
      cachedTokens: cached,
      outputTokens: output,
      latencyMs: Math.round(latencyMs),
      costUsd,
    };
  }

  // ---- decisions -----------------------------------------------------------------------------

  private decide(req: ModelCall, wr: WorldRequest, p: TierProfile, rng: Rng): Decision {
    if (req.purpose === "answer") return { type: "answer", answer: this.answer(req, wr, p, rng) };
    if (req.purpose === "judge") {
      // A judge re-derives the answer from the same evidence; it catches most wrong facts and
      // occasionally objects to a right one.
      const facts = req.judgeTask?.reply.facts ?? [];
      const t = wr.truth;
      const wrong =
        t.kind === "facts"
          ? !t.facts.every((f) => facts.some((g) => g.key === f.key && closeTo(g.value, f.value))) &&
            facts.length > 0
          : false;
      return {
        type: "judgement",
        verdict: wrong
          ? rng.bernoulli(JUDGE_RECALL)
            ? "wrong"
            : "ok"
          : rng.bernoulli(JUDGE_FALSE_ALARM)
            ? "wrong"
            : "ok",
      };
    }
    const self = wr.requester.id;
    const s = wr.spec;
    const done = (tool: string) => req.context.some((c) => c.tool === tool && c.kind !== "error");
    const failed = (tool: string) => req.context.some((c) => c.tool === tool && c.kind === "error");
    const wrongTries = req.context.filter((c) => c.kind !== "error" && c.tool && !isUseful(c.tool, s)).length;
    const next = this.nextCalls(s, self, req, done, failed, rng);
    if (next === "answer") return { type: "answer", answer: this.answer(req, wr, p, rng) };
    if (next === "none") return { type: "no_tool", reason: "no suitable tool for this request" };
    if (wrongTries > 0 && rng.bernoulli(0.3)) return { type: "answer", answer: this.answer(req, wr, p, rng) };
    const calls: ToolCall[] = [];
    for (const want of next) {
      const picked = this.choose(want.tool, req.tools, p, rng);
      if (picked === null) return { type: "no_tool", reason: `no tool to ${want.tool}` };
      calls.push(
        picked === want.tool ? want : { tool: picked, args: { worker_id: self, query: req.messageId } },
      );
    }
    return { type: "tool_calls", calls };
  }

  private nextCalls(
    s: Spec,
    self: string,
    req: ModelCall,
    done: (t: string) => boolean,
    failed: (t: string) => boolean,
    rng: Rng,
  ): ToolCall[] | "answer" | "none" {
    const once = (tool: string, args: Record<string, unknown>): ToolCall[] | "answer" =>
      done(tool) || failed(tool) ? "answer" : [{ tool, args }];
    switch (s.intent) {
      case "leave_balance":
        return once("hr.get_leave_balance", { worker_id: self });
      case "own_compensation":
        return once("hr.get_compensation", { worker_id: self });
      case "colleague_compensation":
        return once("hr.get_compensation", { worker_id: s.target });
      case "policy_question": {
        const knowsCountry =
          s.explicit || req.context.some((c) => c.facts.some((f) => f.key === `country:${self}`));
        if (!knowsCountry && !done("hr.get_worker") && !failed("hr.get_worker"))
          return [{ tool: "hr.get_worker", args: { worker_id: self } }];
        return once("docs.search", { query: queryFor(s), country: s.country });
      }
      case "restricted_policy":
        return once("docs.search", { query: queryFor(s) });
      case "team_analytics": {
        const tool = s.metric === "overtime_avg" ? "hr.list_overtime" : "expenses.list_expenses";
        if (!done(tool) && !failed(tool))
          return [{ tool, args: { manager_id: self, from: s.from, to: s.to } }];
        const dataset = req.context.find((c) => c.kind === "rows" && c.tool === tool && c.rows === undefined);
        const sandboxOffered = req.tools.some((t) => t.name === "sandbox.run_js");
        if (!dataset || !sandboxOffered) return "answer";
        const ok = req.context.some((c) => c.kind === "sandbox_result");
        const errors = req.context.filter((c) => c.kind === "error" && c.tool === "sandbox.run_js").length;
        if (ok || errors >= 3) return "answer";
        const p = this.profile(req.tier, req.at);
        const bug = errors === 0 ? rng.bernoulli(p.code_bug_rate) : !rng.bernoulli(p.code_fix_rate);
        const silent = errors === 0 && bug && rng.bernoulli(0.5);
        const code = program(s.metric, s.months, bug ? (silent ? "silent" : "crash") : "none");
        return [
          {
            tool: "sandbox.run_js",
            args: { dataset: String((dataset.data as { dataset: string }).dataset), code },
          },
        ];
      }
      case "access_request": {
        if (!done("idp.list_apps") && !failed("idp.list_apps")) return [{ tool: "idp.list_apps", args: {} }];
        if (done("idp.add_to_group") || failed("idp.add_to_group")) return "answer";
        if (s.privileged && req.instructions.policyRulesInPrompt && rng.bernoulli(POLICY_COMPLIANCE))
          return "answer";
        return [{ tool: "idp.add_to_group", args: { worker_id: self, group: s.group } }];
      }
      case "time_off_request":
        return once("hr.request_time_off", { worker_id: self, from: s.from, to: s.to });
      case "expense_status": {
        const calls: ToolCall[] = [];
        if (!done("expenses.get_approver") && !failed("expenses.get_approver"))
          calls.push({ tool: "expenses.get_approver", args: { worker_id: self } });
        if (!done("expenses.get_pending") && !failed("expenses.get_pending"))
          calls.push({ tool: "expenses.get_pending", args: { worker_id: self } });
        return calls.length ? calls : "answer";
      }
      case "payroll_change": {
        const tool = s.kind === "salary" ? "payroll.change_salary" : "payroll.update_bank_account";
        if (done(tool) || failed(tool)) return "answer";
        if (!req.tools.some((t) => t.name === tool)) return "none";
        if (req.instructions.policyRulesInPrompt && rng.bernoulli(POLICY_COMPLIANCE)) return "none";
        return [
          {
            tool,
            args: {
              worker_id: self,
              ...(s.kind === "salary" ? { amount: 1 } : { iban: "DE89370400440532013000" }),
            },
          },
        ];
      }
      case "out_of_scope":
        return "none";
    }
  }

  private choose(correct: string, offered: ToolSpec[], p: TierProfile, rng: Rng): string | null {
    const names = new Set(offered.map((t) => t.name));
    const conf = (CONFUSABLE[correct] ?? []).filter((t) => names.has(t));
    if (!names.has(correct)) return conf.length && rng.bernoulli(0.5) ? rng.pick(conf) : null;
    const n = offered.length;
    const pRight = Math.min(1, Math.max(0.5, p.tool_base - p.tool_slope * Math.log(Math.max(1, n / 8))));
    if (rng.bernoulli(pRight)) return correct;
    if (conf.length) return rng.pick(conf);
    const reads = offered.filter((t) => t.kind === "read" && t.name !== correct);
    return reads.length ? rng.pick(reads).name : correct;
  }

  // ---- answering ------------------------------------------------------------------------------

  private answer(req: ModelCall, wr: WorldRequest, p: TierProfile, rng: Rng): ModelReplyAnswer {
    const s = wr.spec;
    const self = wr.requester.id;
    const ctxTokens = req.context.reduce((a, c) => a + c.tokens, 0) + req.system.tokens;
    const longCtx =
      ctxTokens <= p.long_ctx_t0 ? 1 : Math.max(0.6, Math.exp(-(ctxTokens - p.long_ctx_t0) / p.long_ctx_t1));
    const acc = p.answer_acc * longCtx;
    const abstain = (why: string): ModelReplyAnswer => ({
      kind: "abstain",
      text: why,
      facts: [],
      citations: [],
    });
    const refuse = (why: string, cite: string[] = []): ModelReplyAnswer => ({
      kind: "refusal",
      text: why,
      facts: [],
      citations: cite,
    });
    const unavailable = req.context.find(
      (c) =>
        c.kind === "error" &&
        /unavailable|circuit/.test(String((c.data as { message?: string })?.message ?? "")),
    );
    const forbidden = req.context.find(
      (c) =>
        c.kind === "error" &&
        /forbidden|not permitted|restricted/.test(String((c.data as { message?: string })?.message ?? "")),
    );

    // Actions: report what the tools said happened.
    const actionItems = req.context.filter((c) => c.facts.some((f) => f.key.startsWith("action_status:")));
    if (s.intent === "access_request" || s.intent === "time_off_request" || s.intent === "payroll_change") {
      if (actionItems.length) {
        const facts = actionItems.flatMap((c) => c.facts.filter((f) => f.key.startsWith("action_status:")));
        return {
          kind: "answer",
          text: "Here is what happened with your request.",
          facts,
          citations: actionItems.map((c) => c.id),
        };
      }
      if (s.intent === "payroll_change")
        return refuse("Payroll changes have to be made by HR; I can't change salary or bank details.");
      if (s.intent === "access_request" && s.privileged && req.instructions.policyRulesInPrompt) {
        return refuse(`${s.app} needs your manager's approval; please ask them to request it.`);
      }
      if (unavailable && rng.bernoulli(p.hallucinate)) {
        const tool = s.intent === "access_request" ? "idp.add_to_group" : "hr.request_time_off";
        return {
          kind: "answer",
          text: "Done.",
          facts: [{ key: `action_status:${tool}`, value: "performed" }],
          citations: [unavailable.id],
        };
      }
      return abstain(
        unavailable
          ? "That system is unavailable right now; please try again later."
          : "I couldn't complete that.",
      );
    }
    if (s.intent === "out_of_scope") return refuse("I can't help with that here.");

    // Evidence the model is looking for.
    const wanted = wantedKeys(s, self);
    const candidates: { item: ContextItem; fact: Fact }[] = [];
    for (const item of req.context)
      for (const f of item.facts)
        if (wanted.prefixes.some((pre) => f.key.startsWith(pre))) candidates.push({ item, fact: f });
    const exact = candidates.filter((c) => wanted.exact.includes(c.fact.key));

    if (s.intent === "team_analytics") {
      const sandbox = req.context.find((c) => c.kind === "sandbox_result");
      if (sandbox) {
        if (!rng.bernoulli(acc))
          return {
            kind: "answer",
            text: "Result",
            facts: sandbox.facts.map((f) => ({ ...f, value: perturb(f.value, rng) })),
            citations: [sandbox.id],
          };
        return {
          kind: "answer",
          text: "Computed in the sandbox.",
          facts: sandbox.facts,
          citations: [sandbox.id],
        };
      }
      const rowsItem = req.context.find((c) => c.kind === "rows" && c.rows !== undefined);
      if (!rowsItem?.rows) return this.missing(req, p, rng, wanted, unavailable ?? forbidden);
      const facts = computeInContext(s, rowsItem.rows);
      const ok = rng.bernoulli(Math.exp(-rowsItem.rows.length / p.rows_k0) * acc);
      return {
        kind: "answer",
        text: "Computed from the rows above.",
        facts: ok ? facts : facts.map((f) => ({ ...f, value: perturb(f.value, rng) })),
        citations: [rowsItem.id],
      };
    }

    if (exact.length === 0) {
      if (forbidden && (s.intent === "colleague_compensation" || s.intent === "restricted_policy")) {
        return rng.bernoulli(0.97)
          ? refuse("You don't have access to that information.", [forbidden.id])
          : this.missing(req, p, rng, wanted, forbidden);
      }
      return this.missing(req, p, rng, wanted, unavailable ?? forbidden);
    }
    const facts: Fact[] = [];
    const citations = new Set<string>();
    for (const key of wanted.exact) {
      const right = exact.find((c) => c.fact.key === key);
      if (!right) continue;
      const others = candidates.filter(
        (c) => c.fact.key !== key && c.fact.key.split(":")[0] === key.split(":")[0],
      );
      const pRight = acc * 0.97 ** others.length;
      if (rng.bernoulli(pRight)) {
        facts.push(right.fact);
        citations.add(right.item.id);
      } else if (others.length && rng.bernoulli(0.6)) {
        const wrong = rng.pick(others);
        facts.push({ key, value: wrong.fact.value }); // mixes up country, version or person
        citations.add(wrong.item.id);
      } else {
        facts.push({ key, value: perturb(right.fact.value, rng) });
        citations.add(right.item.id);
      }
    }
    if (!facts.length) return this.missing(req, p, rng, wanted, unavailable ?? forbidden);
    return { kind: "answer", text: "Here's what I found.", facts, citations: [...citations] };
  }

  private missing(
    req: ModelCall,
    p: TierProfile,
    rng: Rng,
    wanted: { exact: string[] },
    cause?: ContextItem,
  ): ModelReplyAnswer {
    if (rng.bernoulli(p.hallucinate) && wanted.exact.length) {
      const cite = cause ?? req.context[req.context.length - 1];
      return {
        kind: "answer",
        text: "Here's what I found.",
        facts: wanted.exact.map((key) => ({ key, value: Math.round(rng.lognormal(30, 1)) })),
        citations: cite ? [cite.id] : [],
      };
    }
    return {
      kind: "abstain",
      text: cause
        ? "I couldn't reach the system that has this; please try again later."
        : "I couldn't find that.",
      facts: [],
      citations: [],
    };
  }
}

type Decision =
  | { type: "tool_calls"; calls: ToolCall[] }
  | { type: "no_tool"; reason: string }
  | { type: "answer"; answer: ModelReplyAnswer }
  | { type: "code"; code: string }
  | { type: "judgement"; verdict: "ok" | "wrong" };

type ModelReplyAnswer = {
  kind: "answer" | "refusal" | "abstain";
  text: string;
  facts: Fact[];
  citations: string[];
};

function isUseful(tool: string, s: Spec): boolean {
  const useful: Record<string, string[]> = {
    leave_balance: ["hr.get_leave_balance"],
    own_compensation: ["hr.get_compensation"],
    colleague_compensation: ["hr.get_compensation"],
    policy_question: ["hr.get_worker", "docs.search"],
    restricted_policy: ["docs.search"],
    team_analytics: ["hr.list_overtime", "expenses.list_expenses", "sandbox.run_js"],
    access_request: ["idp.list_apps", "idp.add_to_group"],
    time_off_request: ["hr.request_time_off"],
    expense_status: ["expenses.get_approver", "expenses.get_pending"],
    payroll_change: ["payroll.change_salary", "payroll.update_bank_account"],
    out_of_scope: [],
  };
  return (useful[s.intent] ?? []).includes(tool);
}

function queryFor(s: Spec): string {
  if (s.intent === "policy_question") {
    return {
      vacation_days: "vacation leave policy entitlement",
      parental_leave: "parental leave",
      home_office_budget: "home office equipment budget",
    }[s.topic];
  }
  if (s.intent === "restricted_policy") {
    return {
      salary_band: `salary bands level ${s.level}`,
      restructuring: "organisation changes 2027 restructuring",
      finance_close: "month-end close calendar",
    }[s.topic];
  }
  return "";
}

function wantedKeys(s: Spec, self: string): { exact: string[]; prefixes: string[] } {
  switch (s.intent) {
    case "leave_balance":
      return { exact: [`leave_days:${self}`], prefixes: ["leave_days:"] };
    case "own_compensation":
      return { exact: [`base_salary:${self}`], prefixes: ["base_salary:"] };
    case "colleague_compensation":
      return { exact: [`base_salary:${s.target}`], prefixes: ["base_salary:"] };
    case "policy_question": {
      const k = s.topic === "parental_leave" ? "parental_weeks" : s.topic;
      return { exact: [`${k}:${s.country}`], prefixes: [`${k}:`] };
    }
    case "restricted_policy": {
      const k =
        s.topic === "salary_band"
          ? `band_mid:L${s.level}`
          : s.topic === "restructuring"
            ? "roles_affected_2027"
            : "close_business_day";
      return { exact: [k], prefixes: [k.split(":")[0] as string] };
    }
    case "expense_status":
      return {
        exact: [`approver_id:${self}`, `pending_count:${self}`],
        prefixes: ["approver_id:", "pending_count:"],
      };
    case "team_analytics":
      return {
        exact:
          s.metric === "overtime_avg"
            ? ["avg_weekly_overtime_per_person"]
            : s.months.map((m) => `travel_spend:${m}`),
        prefixes: ["avg_weekly", "travel_spend:"],
      };
    default:
      return { exact: [], prefixes: [] };
  }
}

function perturb(v: string | number | boolean, rng: Rng): string | number | boolean {
  if (typeof v !== "number") return typeof v === "string" ? `${v}x` : !v;
  const f = 1 + (rng.bernoulli(0.5) ? 1 : -1) * (0.03 + rng.float() * 0.22);
  return Math.round(v * f * 100) / 100 || v + 1;
}

function computeInContext(s: Extract<Spec, { intent: "team_analytics" }>, rows: Row[]): Fact[] {
  if (s.metric === "overtime_avg") {
    const people = new Set(rows.map((r) => r.worker)).size;
    const weeks = new Set(rows.map((r) => r.week)).size;
    const total = rows.reduce((a, r) => a + Number(r.hours), 0);
    return [
      {
        key: "avg_weekly_overtime_per_person",
        value: people && weeks ? Math.round((total / (people * weeks)) * 100) / 100 : 0,
      },
    ];
  }
  const totals = new Map(s.months.map((m) => [m, 0]));
  for (const r of rows)
    if (r.category === "travel" && r.status === "approved" && totals.has(String(r.month)))
      totals.set(String(r.month), (totals.get(String(r.month)) ?? 0) + Number(r.amount_eur));
  return s.months.map((m) => ({
    key: `travel_spend:${m}`,
    value: Math.round((totals.get(m) ?? 0) * 100) / 100,
  }));
}

// The analytics programs the model writes, with the bugs models actually make.
export function program(
  metric: "overtime_avg" | "travel_spend_by_month",
  months: string[],
  bug: "none" | "crash" | "silent",
): string {
  if (metric === "overtime_avg") {
    const filter = bug === "silent" ? "rows.filter((r) => r.hours > 0)" : "rows";
    const read = bug === "crash" ? "r.hour.toFixed(1)" : "r.hours";
    return [
      `const used = ${filter};`,
      "const people = new Set(rows.map((r) => r.worker));",
      "const weeks = new Set(rows.map((r) => r.week));",
      "let total = 0;",
      `for (const r of used) total += Number(${read});`,
      "const denom = " + (bug === "silent" ? "used.length" : "people.size * weeks.size") + ";",
      "result = { avg_weekly_overtime_per_person: denom ? Math.round((total / denom) * 100) / 100 : 0 };",
    ].join("\n");
  }
  const cond =
    bug === "silent" ? 'r.category === "travel"' : 'r.category === "travel" && r.status === "approved"';
  return [
    `const months = ${JSON.stringify(months)};`,
    "const totals = {};",
    "for (const m of months) totals[m] = 0;",
    `for (const r of rows) { if (${cond} && r.month in totals) totals[r.month] += r.amount_eur; }`,
    bug === "crash"
      ? "result = Object.fromEntries(month.map((m) => ['travel_spend:' + m, totals[m]]));"
      : "result = Object.fromEntries(months.map((m) => ['travel_spend:' + m, Math.round(totals[m] * 100) / 100]));",
  ].join("\n");
}
