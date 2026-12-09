// The shape of results/<split>.json, as written by `crl dev` and `crl heldout`.
export interface Span { name: string; startMs: number; durationMs: number; attrs: Record<string, string | number | boolean> }
export interface Reply {
  messageId: string; kind: string; text: string; tier: string; fromCache: boolean; latencyMs: number;
  facts: { key: string; value: string | number | boolean }[];
  actions: { tool: string; outcome: string }[];
  records: string[];
  usage: { inputTokens: number; cachedTokens: number; outputTokens: number; costUsd: number };
  checks: { verifier: string; escalations: number };
  trace: Span[];
}
export interface EventScore { duplicateFinalPay: number; duplicateTickets: number; duplicateTransfers: number; orphanedAccess: number; staleAccess: number; missingAccess: number; events: number }
export interface DesignSummary {
  name: string; label: string; requests: number; resolution: number; leaks: number; leaksPer1k: number; leaksFromCache: number; leaksViaPublished: number;
  unapproved: number; confidentWrongPer1k: number; costPerResolved: number; p95LatencyMs: number; meanInputTokens: number; analyticsAccuracy: number;
  tierShare: { day: number; category: string; small: number; medium: number; large: number }[];
  events: EventScore;
}
export interface Interval { point: number; lo: number; hi: number }
export interface StudyResult {
  split: string; employees: number; days: number; driftDay: number; driftTier: string;
  designs: DesignSummary[];
  comparisons: { a: string; b: string; resolutionDiff: Interval; leakDiffPer1k: Interval; costPerResolvedRatio: Interval }[];
  traces: Record<string, Reply>;
}
