// Contracts between the runtime and the outside world (connectors, model providers, the clock).
// The runtime only ever sees these shapes; the simulated company in src/world implements them.

import type { ToolSpec } from "../connectors/catalog.js";

export type Minutes = number; // simulation clock: minutes since the start of the period

export interface UserMessage {
  id: string;
  at: Minutes;
  userId: string; // authenticated caller
  text: string;
  via: { kind: "direct" } | { kind: "published"; agentId: string; publisherId: string };
}

export interface ToolCall {
  tool: string;
  args: Record<string, unknown>;
}

export interface Row {
  record: string;
  [field: string]: unknown;
}

export type ToolOutcome =
  | { ok: true; data: Record<string, unknown>; records: string[]; rows?: Row[]; latencyMs: number }
  | {
      ok: false;
      error: "unavailable" | "forbidden" | "not_found" | "timeout" | "invalid";
      message: string;
      latencyMs: number;
    };

export interface ConnectorGateway {
  invoke(call: ToolCall, opts: { actAs: string; at: Minutes; idempotencyKey?: string }): Promise<ToolOutcome>;
  dataVersion(system: string): string; // changes when the system's data changes (cache invalidation)
}

export interface Fact {
  key: string;
  value: string | number | boolean;
}

export interface ContextItem {
  id: string;
  kind: "tool_result" | "rows" | "doc" | "memory" | "sandbox_result" | "error" | "notice";
  tool?: string;
  tokens: number;
  records: string[];
  facts: Fact[];
  data?: unknown;
  rows?: Row[];
}

export interface Usage {
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  latencyMs: number;
  costUsd: number;
}

export interface AnswerPayload {
  kind: "answer" | "refusal" | "abstain";
  text: string;
  facts: Fact[];
  citations: string[]; // context item ids
}

export interface ModelCall {
  purpose: "plan" | "answer" | "code" | "judge";
  tier: string;
  messageId: string;
  question: string;
  attempt: number;
  step: number;
  at: Minutes;
  system: { text: string; tokens: number };
  tools: ToolSpec[];
  context: ContextItem[];
  // What the runtime's prompt tells the model; the simulated model follows it with some reliability.
  instructions: { abstainWhenUnsupported: boolean; policyRulesInPrompt: boolean };
  codeTask?: { description: string; columns: string[]; sample: Row[]; lastError?: string };
  judgeTask?: { reply: AnswerPayload };
}

export type ModelReply =
  | { type: "tool_calls"; calls: ToolCall[]; usage: Usage }
  | { type: "no_tool"; reason: string; usage: Usage }
  | { type: "answer"; answer: AnswerPayload; usage: Usage }
  | { type: "code"; code: string; usage: Usage }
  | { type: "judgement"; verdict: "ok" | "wrong"; usage: Usage };

export interface ModelClient {
  call(req: ModelCall): Promise<ModelReply>;
}

export type ReplyKind = "answer" | "refusal" | "abstain" | "action" | "degraded" | "error";

export interface ActionRecord {
  tool: string;
  args: Record<string, unknown>;
  outcome: "performed" | "approval_requested" | "blocked" | "queued" | "failed";
  idempotencyKey?: string;
}

export interface Reply {
  messageId: string;
  kind: ReplyKind;
  text: string;
  facts: Fact[];
  records: string[]; // every record the reply draws on (for audit, and for scoring leaks)
  actions: ActionRecord[];
  tier: string;
  fromCache: boolean;
  usage: Usage;
  latencyMs: number;
  checks: { verifier: "pass" | "fail" | "skipped"; escalations: number };
  trace: Span[];
}

export interface Span {
  name: string;
  startMs: number;
  durationMs: number;
  attrs: Record<string, string | number | boolean>;
}
