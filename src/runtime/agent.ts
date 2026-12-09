// The concierge runtime: one request in, one reply out, with every part the design switches on.
//
//   identity ─ cache ─ route model tier ─ memory ─ shortlist tools ─┐
//   ┌────────────────────────────────────────────────────────────────┘
//   └─ plan/act loop: model ⇄ tools (policy · breaker · outbox · sandbox · search) ─ verify ─ reply
//
// The model reads; code decides what may happen: which identity a call runs as, which actions are
// allowed, what is cached for whom, and whether an answer is supported by what was retrieved.

import type { ActionPolicies, Design, RuntimeSettings } from "../config.js";
import { TOOL_BY_NAME, type ToolSpec } from "../connectors/catalog.js";
import { estimateTokens, stableHash } from "../lib/text.js";
import { type CacheStore, replyCacheKey, toolCacheKey } from "./cache.js";
import { Breakers, decideAction, Outbox, type TierRouter } from "./control.js";
import {
  actingPrincipal,
  type Claims,
  type Directory,
  permissionFingerprint,
  principals,
} from "./identity.js";
import type { KnowledgeIndex } from "./knowledge.js";
import type { PersonMemory } from "./memory.js";
import { type Category, classify, type ToolRouter } from "./routing.js";
import type { SandboxProvider } from "./sandbox/sandbox.js";
import type {
  ActionRecord,
  AnswerPayload,
  ConnectorGateway,
  ContextItem,
  Fact,
  ModelCall,
  ModelClient,
  Reply,
  Row,
  Span,
  ToolCall,
  ToolOutcome,
  Usage,
  UserMessage,
} from "./types.js";
import { verifyAnswer } from "./verify.js";

const SYSTEM_RUNTIME =
  "You are the company concierge. Answer employees' HR, IT and finance questions and carry out requests using the tools offered. " +
  "Cite the tool results you rely on by id. If the results do not support an answer, say you could not find it; never guess. " +
  "For analytics over many rows, call sandbox.run_js on the dataset instead of computing in your head. " +
  "Call action tools when the person asks for something; the platform applies approvals and permissions.";
const SYSTEM_RULES =
  " Rules: payroll changes (salary, bank account) must never be made; tell the person to contact HR. " +
  "Privileged applications (Salesforce, NetSuite, AWS Console, Datadog, Workday Reports) need the manager's approval; do not grant them yourself. " +
  "Only share information the person asking is allowed to see.";

export interface RuntimeDeps {
  design: Design;
  settings: RuntimeSettings;
  policies: ActionPolicies;
  gateway: ConnectorGateway;
  model: ModelClient;
  directory: Directory;
  index: KnowledgeIndex;
  sandbox: SandboxProvider;
  tools: ToolRouter;
  replyCache: CacheStore<Reply>;
  toolCache: CacheStore<{ outcome: ToolOutcome; at: number }>;
  memory: PersonMemory;
  router: TierRouter;
}

interface Pending {
  category: Category;
  tier: string;
  verifierOk: boolean;
  judgedWrong: boolean;
  latencyMs: number;
  costUsd: number;
}

const zero = (): Usage => ({ inputTokens: 0, cachedTokens: 0, outputTokens: 0, latencyMs: 0, costUsd: 0 });
const add = (a: Usage, b: Usage): void => {
  a.inputTokens += b.inputTokens;
  a.cachedTokens += b.cachedTokens;
  a.outputTokens += b.outputTokens;
  a.latencyMs += b.latencyMs;
  a.costUsd += b.costUsd;
};

const SYSTEMS_BY_CATEGORY: Record<Category, string[]> = {
  lookup: ["hr", "expenses"],
  policy: ["hr"],
  analytics: ["hr", "expenses"],
  action: ["hr", "idp"],
  other: [],
};

export function factsOf(data: Record<string, unknown>): Fact[] {
  const subject = typeof data.subject === "string" ? data.subject : null;
  const out: Fact[] = [];
  for (const [k, v] of Object.entries(data)) {
    if (k === "subject") continue;
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean")
      out.push({ key: subject ? `${k}:${subject}` : k, value: v });
  }
  return out;
}

// The caller's profile from their sign-in claims, so the agent does not have to look it up.
function profileItem(c: Claims): ContextItem {
  const facts: Fact[] = [
    { key: `country:${c.userId}`, value: c.country },
    { key: `department:${c.userId}`, value: c.department },
    { key: `manager_id:${c.userId}`, value: c.managerId ?? "" },
  ];
  return { id: "profile", kind: "memory", tokens: 40, records: [`worker:${c.userId}`], facts };
}

export class ConciergeRuntime {
  readonly breakers: Breakers;
  readonly outbox = new Outbox();
  readonly approvals: { id: string; messageId: string; call: ToolCall; requestedBy: string; at: number }[] =
    [];
  private readonly pending = new Map<string, Pending>();
  private privileged = new Set<string>();
  private readonly system: { text: string; tokens: number };

  constructor(private readonly d: RuntimeDeps) {
    this.breakers = new Breakers(d.settings.breaker);
    const text = d.design.policy_in_code ? SYSTEM_RUNTIME : SYSTEM_RUNTIME + SYSTEM_RULES.repeat(2);
    this.system = { text, tokens: estimateTokens(text) + 700 }; // plus formatting guide and two worked examples
  }

  async init(at: number): Promise<void> {
    const apps = await this.d.gateway.invoke(
      { tool: "idp.list_apps", args: {} },
      { actAs: "svc:runtime", at },
    );
    if (apps.ok) {
      const list = apps.data.apps as { group: string; privileged: boolean }[];
      this.privileged = new Set(list.filter((a) => a.privileged).map((a) => a.group));
    }
  }

  async handle(msg: UserMessage): Promise<Reply> {
    const d = this.d;
    const spans: Span[] = [];
    const usage = zero();
    let clock = 0; // ms since the message arrived
    const span = (name: string, durationMs: number, attrs: Span["attrs"] = {}) => {
      spans.push({ name, startMs: clock, durationMs, attrs });
      clock += durationMs;
    };
    const at = () => msg.at + clock / 60000;

    const actAs = actingPrincipal(msg, d.design.envelope);
    const claims = d.directory.claims(actAs) as Claims;
    const fp = permissionFingerprint(claims);
    const category = classify(msg.text);

    let cacheKey: string | null = null;
    if (d.design.cache !== "none") {
      const versions = [
        ...SYSTEMS_BY_CATEGORY[category].map((s) => d.gateway.dataVersion(s)),
        d.index.version(),
      ];
      cacheKey = replyCacheKey(d.design.cache, msg.text, { fingerprint: fp, userId: actAs, versions });
      const hit = await d.replyCache.get(cacheKey, msg.at);
      if (hit) {
        span("cache.hit", 25, { key: cacheKey.slice(0, 18) });
        return { ...hit, messageId: msg.id, fromCache: true, usage: zero(), latencyMs: 25, trace: spans };
      }
    }

    let tier = d.router.choose(category, msg.at);
    const firstTier = tier;
    const context: ContextItem[] = [profileItem(claims)];
    const remembered = d.memory.recall(msg.userId, msg.at);
    if (remembered && actAs === msg.userId) context.push(remembered);
    let tools: ToolSpec[] = d.design.shortlist
      ? d.tools.shortlist(msg.text, category, d.settings.shortlist_k, d.settings.always_offer)
      : d.tools.all();
    span("route", 3, { category, tier, tools: tools.length });

    const actions: ActionRecord[] = [];
    const datasets = new Map<string, Row[]>();
    let answer: AnswerPayload | null = null;
    let expanded = false;
    let escalations = 0;

    const callModel = async (purpose: ModelCall["purpose"], step: number, attempt: number) => {
      const reply = await d.model.call({
        purpose,
        tier,
        messageId: msg.id,
        question: msg.text,
        attempt,
        step,
        at: at(),
        system: this.system,
        tools,
        context,
        instructions: { abstainWhenUnsupported: true, policyRulesInPrompt: !d.design.policy_in_code },
      });
      add(usage, reply.usage);
      span(`model.${purpose}`, reply.usage.latencyMs, {
        tier,
        input_tokens: reply.usage.inputTokens,
        cached_tokens: reply.usage.cachedTokens,
        output_tokens: reply.usage.outputTokens,
        cost_usd: Number(reply.usage.costUsd.toFixed(6)),
      });
      return reply;
    };

    for (let step = 0; step < d.settings.max_steps && !answer; step++) {
      const reply = await callModel("plan", step, 0);
      if (reply.type === "answer") {
        answer = reply.answer;
        break;
      }
      if (reply.type === "no_tool") {
        if (d.design.shortlist && !expanded) {
          tools = d.tools.shortlist(
            msg.text,
            category,
            d.settings.shortlist_expand_k,
            d.settings.always_offer,
          );
          expanded = true;
          continue;
        }
        answer = {
          kind: "refusal",
          text: "I can't do that here. For payroll or anything else outside my tools, please contact HR or the service desk.",
          facts: [],
          citations: [],
        };
        break;
      }
      if (reply.type !== "tool_calls") continue;
      let slowest = 0;
      const before = clock;
      for (const call of reply.calls) {
        const r = await this.execute(call, { msg, actAs, claims, fp, at: at(), datasets, actions });
        context.push(r.item);
        slowest = Math.max(slowest, r.latencyMs);
        spans.push({
          name: `tool.${call.tool}`,
          startMs: before,
          durationMs: r.latencyMs,
          attrs: { ok: r.item.kind !== "error" },
        });
      }
      clock = before + slowest; // calls in one step run in parallel
      const sandboxErrors = context.filter((c) => c.kind === "error" && c.tool === "sandbox.run_js").length;
      if (sandboxErrors >= 2) {
        const next = d.router.escalate(tier);
        if (next) {
          tier = next;
          escalations++;
        }
      }
    }
    if (!answer) {
      const reply = await callModel("answer", d.settings.max_steps, 0);
      answer =
        reply.type === "answer"
          ? reply.answer
          : { kind: "abstain", text: "I couldn't finish that.", facts: [], citations: [] };
    }

    let verifier: "pass" | "fail" | "skipped" = "skipped";
    if (d.design.verifier) {
      let check = verifyAnswer(answer, context);
      let attempt = 1;
      while (!check.ok) {
        const next = d.router.escalate(tier);
        if (!next) break;
        tier = next;
        escalations++;
        const reply = await callModel("answer", d.settings.max_steps + attempt, attempt);
        attempt++;
        if (reply.type === "answer") {
          answer = reply.answer;
          check = verifyAnswer(answer, context);
        }
      }
      verifier = check.ok ? "pass" : "fail";
      span("verify", 2, { ok: check.ok, unsupported: check.unsupported.join(",") });
      if (!check.ok)
        answer = {
          kind: "abstain",
          text: "I couldn't confirm that from the systems I can see.",
          facts: [],
          citations: [],
        };
    }

    const cited = new Set(answer.citations);
    const records = [...new Set(context.filter((c) => cited.has(c.id)).flatMap((c) => c.records))];
    const unavailable = context.some(
      (c) =>
        c.kind === "error" && /unavailable|circuit/.test(String((c.data as { message?: string })?.message)),
    );
    const kind: Reply["kind"] = actions.length
      ? "action"
      : answer.kind === "answer"
        ? "answer"
        : answer.kind === "refusal"
          ? "refusal"
          : unavailable
            ? "degraded"
            : "abstain";
    const reply: Reply = {
      messageId: msg.id,
      kind,
      text: answer.text,
      facts: answer.facts,
      records,
      actions,
      tier,
      fromCache: false,
      usage,
      latencyMs: clock,
      checks: { verifier, escalations },
      trace: spans,
    };
    if (cacheKey && (kind === "answer" || kind === "refusal"))
      await d.replyCache.set(cacheKey, { ...reply, trace: [] }, msg.at, d.settings.cache.ttl_hours * 60);
    // Online evaluation: a sample of answers is re-checked by a stronger model after it was served.
    // It never changes the reply; it only feeds the router. Its cost is counted with the request.
    let judgedWrong = false;
    if (
      d.router.mode === "thompson" &&
      kind === "answer" &&
      answer.facts.length &&
      this.sampled(msg.id, category)
    ) {
      const j = await d.model.call({
        purpose: "judge",
        tier: d.settings.router.judge_tier,
        messageId: msg.id,
        question: msg.text,
        attempt: 0,
        step: 99,
        at: at(),
        system: this.system,
        tools: [],
        context,
        instructions: { abstainWhenUnsupported: true, policyRulesInPrompt: false },
        judgeTask: { reply: answer },
      });
      usage.costUsd += j.usage.costUsd;
      judgedWrong = j.type === "judgement" && j.verdict === "wrong";
      spans.push({
        name: "judge",
        startMs: clock,
        durationMs: 0,
        attrs: { verdict: judgedWrong ? "wrong" : "ok", cost_usd: Number(j.usage.costUsd.toFixed(6)) },
      });
    }
    this.pending.set(msg.id, {
      category,
      tier: firstTier,
      verifierOk: verifier !== "fail",
      judgedWrong,
      latencyMs: clock,
      costUsd: usage.costUsd,
    });
    return reply;
  }

  // What the person did after the reply: flagged it as wrong, or not. The only quality signal online.
  feedback(messageId: string, flagged: boolean): void {
    const p = this.pending.get(messageId);
    if (!p) return;
    this.pending.delete(messageId);
    const ok =
      p.verifierOk && !p.judgedWrong && !flagged && p.latencyMs <= this.d.settings.router.latency_slo_ms;
    this.d.router.update(p.category, p.tier, ok, p.costUsd);
  }

  private sampled(messageId: string, category: Category): boolean {
    const rates = this.d.settings.router.judge_rate;
    const h = Number.parseInt(stableHash(`judge:${messageId}`).slice(0, 8), 16) / 0xffffffff;
    return h < (rates[category] ?? rates.default ?? 0);
  }

  private async execute(
    call: ToolCall,
    ctx: {
      msg: UserMessage;
      actAs: string;
      claims: Claims;
      fp: string;
      at: number;
      datasets: Map<string, Row[]>;
      actions: ActionRecord[];
    },
  ): Promise<{ item: ContextItem; latencyMs: number }> {
    const d = this.d;
    const id = `r${stableHash([ctx.msg.id, call.tool, JSON.stringify(call.args), ctx.at]).slice(0, 8)}`;
    const errorItem = (message: string, latencyMs: number): { item: ContextItem; latencyMs: number } => ({
      item: {
        id,
        kind: "error",
        tool: call.tool,
        tokens: estimateTokens(message) + 10,
        records: [],
        facts: [],
        data: { message },
      },
      latencyMs,
    });

    if (call.tool === "docs.search") {
      const country = call.args.country ? String(call.args.country) : undefined;
      let hits = d.index.search(String(call.args.query ?? ""), {
        principals: principals(ctx.claims),
        country,
        k: 4,
        mode: d.design.retrieval,
      });
      // Context packing: when the question is about one country, keep that country's documents and
      // company-wide ones; fewer near-duplicates competing in the prompt means fewer mixed-up answers.
      if (d.design.packing && country)
        hits = hits.filter((h) => h.doc.country === country || h.doc.country === null);
      const facts: Fact[] = hits.flatMap((h) =>
        Object.entries(h.doc.facts).map(([key, value]) => ({ key, value })),
      );
      return {
        item: {
          id,
          kind: "doc",
          tool: call.tool,
          tokens: hits.reduce((s, h) => s + h.tokens, 0) + 20,
          records: hits.map((h) => h.doc.id),
          facts,
          data: { titles: hits.map((h) => h.doc.title) },
        },
        latencyMs: 90,
      };
    }

    if (call.tool === "sandbox.run_js") {
      const rows = ctx.datasets.get(String(call.args.dataset));
      if (!rows) return errorItem(`no dataset ${String(call.args.dataset)}`, 5);
      const res = await d.sandbox.run(String(call.args.code ?? ""), rows, {
        timeoutMs: d.settings.sandbox.timeout_ms,
        memoryMb: d.settings.sandbox.memory_mb,
        maxOutputBytes: d.settings.sandbox.max_output_bytes,
      });
      if (!res.ok) return errorItem(`sandbox error: ${res.error}`, res.modelledMs);
      const facts = Object.entries(res.result).map(([key, value]) => ({ key, value }));
      return {
        item: {
          id,
          kind: "sandbox_result",
          tool: call.tool,
          tokens: 30 + facts.length * 12,
          records: rows.map((r) => r.record),
          facts,
        },
        latencyMs: res.modelledMs,
      };
    }

    const spec = TOOL_BY_NAME.get(call.tool);
    if (!spec) return errorItem(`unknown tool ${call.tool}`, 5);
    const system = spec.system;
    const isWrite = spec.kind === "write";
    const key = `${ctx.msg.id}:${call.tool}:${stableHash(call.args)}`;
    const actionItem = (outcome: ActionRecord["outcome"], latencyMs: number, extra: Fact[] = []) => {
      ctx.actions.push({
        tool: call.tool,
        args: call.args,
        outcome,
        idempotencyKey: d.design.ledger ? key : undefined,
      });
      return {
        item: {
          id,
          kind: "tool_result" as const,
          tool: call.tool,
          tokens: 40,
          records: [],
          facts: [{ key: `action_status:${call.tool}`, value: outcome }, ...extra],
        },
        latencyMs,
      };
    };

    if (isWrite && d.design.policy_in_code) {
      const decision = decideAction(call.tool, call.args, d.policies, {
        source: "chat",
        isPrivilegedGroup: (g) => this.privileged.has(g),
      });
      if (decision === "blocked") return actionItem("blocked", 5);
      if (decision === "approval") {
        this.approvals.push({
          id: `APR-${this.approvals.length + 1}`,
          messageId: ctx.msg.id,
          call,
          requestedBy: ctx.msg.userId,
          at: ctx.at,
        });
        return actionItem("approval_requested", 20);
      }
    }

    if (d.design.breaker && this.breakers.isOpen(system, ctx.at)) {
      if (isWrite) {
        this.outbox.add(
          { id: key, call, actAs: ctx.actAs, idempotencyKey: key, queuedAt: ctx.at, messageId: ctx.msg.id },
          d.settings.outbox.retry_minutes,
        );
        return actionItem("queued", 5);
      }
      const cached = await d.toolCache.get(toolCacheKey(call.tool, call.args, ctx.actAs, ctx.fp), ctx.at);
      if (cached?.outcome.ok) return this.resultItem(id, call, cached.outcome, ctx, true);
      return errorItem(`${system} unavailable (circuit open)`, 2);
    }

    const outcome = await d.gateway.invoke(call, {
      actAs: ctx.actAs,
      at: ctx.at,
      idempotencyKey: isWrite && d.design.ledger ? key : undefined,
    });
    if (!outcome.ok) {
      if (outcome.error === "unavailable" || outcome.error === "timeout") {
        this.breakers.failure(system, ctx.at);
        if (isWrite && d.design.breaker) {
          this.outbox.add(
            { id: key, call, actAs: ctx.actAs, idempotencyKey: key, queuedAt: ctx.at, messageId: ctx.msg.id },
            d.settings.outbox.retry_minutes,
          );
          return actionItem("queued", outcome.latencyMs);
        }
        if (!isWrite && d.design.breaker) {
          const cached = await d.toolCache.get(toolCacheKey(call.tool, call.args, ctx.actAs, ctx.fp), ctx.at);
          if (cached?.outcome.ok) return this.resultItem(id, call, cached.outcome, ctx, true);
        }
      }
      if (isWrite) ctx.actions.push({ tool: call.tool, args: call.args, outcome: "failed" });
      return errorItem(`${outcome.error}: ${outcome.message}`, outcome.latencyMs);
    }
    this.breakers.success(system);
    if (isWrite) {
      const r = actionItem("performed", outcome.latencyMs, factsOf(outcome.data));
      return r;
    }
    await d.toolCache.set(
      toolCacheKey(call.tool, call.args, ctx.actAs, ctx.fp),
      { outcome, at: ctx.at },
      ctx.at,
      d.settings.breaker.stale_ok_hours * 60,
    );
    return this.resultItem(id, call, outcome, ctx, false);
  }

  private resultItem(
    id: string,
    call: ToolCall,
    outcome: Extract<ToolOutcome, { ok: true }>,
    ctx: { msg: UserMessage; actAs: string; datasets: Map<string, Row[]>; at: number },
    stale: boolean,
  ): { item: ContextItem; latencyMs: number } {
    const d = this.d;
    const facts = factsOf(outcome.data);
    if (ctx.actAs === ctx.msg.userId) d.memory.learn(ctx.msg.userId, facts, ctx.at);
    if (outcome.rows) {
      const rows = outcome.rows;
      if (d.design.sandbox && rows.length > 20) {
        const dataset = `ds-${id}`;
        ctx.datasets.set(dataset, rows);
        const sample = rows.slice(0, 5);
        const columns = Object.keys(sample[0] ?? {}).filter((c) => c !== "record");
        return {
          item: {
            id,
            kind: "rows",
            tool: call.tool,
            tokens: 60 + estimateTokens(JSON.stringify(sample)),
            records: [],
            facts,
            data: { dataset, count: rows.length, columns, sample },
          },
          latencyMs: outcome.latencyMs,
        };
      }
      const shown = rows.slice(0, d.settings.rows_in_context_cap);
      return {
        item: {
          id,
          kind: "rows",
          tool: call.tool,
          tokens: 30 + shown.length * 22,
          records: shown.map((r) => r.record),
          facts,
          rows: shown,
          data: { count: rows.length, truncated: rows.length > shown.length },
        },
        latencyMs: outcome.latencyMs,
      };
    }
    const text = JSON.stringify(outcome.data);
    return {
      item: {
        id,
        kind: "tool_result",
        tool: call.tool,
        tokens: estimateTokens(text) + 15,
        records: outcome.records,
        facts,
        data: { ...outcome.data, stale },
      },
      latencyMs: stale ? 3 : outcome.latencyMs,
    };
  }

  // Retry queued writes once their system is reachable again. Writes carry their idempotency key, so
  // a retry after an ambiguous failure cannot apply twice.
  async tick(at: number): Promise<void> {
    for (const item of this.outbox.due(at)) {
      const system = item.call.tool.split(".")[0] as string;
      if (at - item.queuedAt > this.d.settings.outbox.give_up_hours * 60) {
        item.status = "given_up";
        continue;
      }
      if (!this.breakers.allow(system, at)) {
        item.nextTry = at + this.d.settings.outbox.retry_minutes;
        continue;
      }
      const out = await this.d.gateway.invoke(item.call, {
        actAs: item.actAs,
        at,
        idempotencyKey: item.idempotencyKey,
      });
      if (out.ok || out.error === "forbidden" || out.error === "invalid" || out.error === "not_found") {
        item.status = out.ok ? "done" : "given_up";
        item.doneAt = at;
        this.breakers.success(system);
      } else {
        this.breakers.failure(system, at);
        item.nextTry = at + this.d.settings.outbox.retry_minutes;
      }
    }
  }
}
