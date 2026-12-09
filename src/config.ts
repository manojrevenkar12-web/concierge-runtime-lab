import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { z } from "zod";

const ROOT = new URL("..", import.meta.url).pathname;
export const repoPath = (...parts: string[]): string => join(ROOT, ...parts);

const Outage = z.object({ system: z.string(), from_day: z.number(), hours: z.number() });
const Split = z.object({
  seed: z.number(),
  employees: z.number(),
  countries: z.array(z.string()),
  days: z.number(),
  requests_per_employee_per_week: z.number(),
  drift: z.object({
    day: z.number(),
    tier: z.string(),
    code_bug_rate: z.number(),
    answer_acc_delta: z.number(),
  }),
  policy_update_day: z.number(),
  outages: z.array(Outage),
});
export type SplitConfig = z.infer<typeof Split>;

const World = z.object({
  splits: z.record(Split),
  company: z.object({
    departments: z.array(z.string()),
    span: z.object({ min: z.number(), max: z.number() }),
    hr_admins_per_country: z.number(),
    finance_controllers: z.number(),
    it_admins: z.number(),
    share_published: z.number(),
  }),
  requests: z.record(z.number()),
  events: z.object({
    hires_per_100_per_week: z.number(),
    job_changes_per_100_per_week: z.number(),
    terminations_per_100_per_week: z.number(),
    duplicate_delivery: z.number(),
    reorder: z.number(),
    ambiguous_timeout: z.number(),
  }),
  feedback: z.object({ flag_if_wrong: z.number(), flag_if_right: z.number() }),
});
export type WorldConfig = z.infer<typeof World>;

const Tier = z.object({
  price_in: z.number(),
  price_out: z.number(),
  price_cached_in: z.number(),
  ttft_ms: z.number(),
  prefill_ms_per_1k: z.number(),
  decode_ms_per_token: z.number(),
  tool_base: z.number(),
  tool_slope: z.number(),
  answer_acc: z.number(),
  hallucinate: z.number(),
  rows_k0: z.number(),
  code_bug_rate: z.number(),
  code_fix_rate: z.number(),
  long_ctx_t0: z.number(),
  long_ctx_t1: z.number(),
});
export type TierProfile = z.infer<typeof Tier>;
const Models = z.object({
  tiers: z.record(Tier),
  live: z.record(z.record(z.string())),
});
export type ModelsConfig = z.infer<typeof Models>;

export const DesignFlags = z.object({
  label: z.string(),
  envelope: z.boolean(),
  cache: z.enum(["none", "identity", "scoped"]),
  retrieval: z.enum(["pre_filter", "post_filter"]),
  packing: z.boolean(),
  shortlist: z.boolean(),
  sandbox: z.boolean(),
  verifier: z.boolean(),
  policy_in_code: z.boolean(),
  ledger: z.boolean(),
  breaker: z.boolean(),
  router: z.enum(["fixed_small", "fixed_medium", "fixed_large", "cascade", "thompson"]),
});
export type Design = z.infer<typeof DesignFlags> & { name: string };

const ActionPolicy = z.enum(["auto", "by_app", "event_only", "blocked"]);
export type ActionPolicyKind = z.infer<typeof ActionPolicy>;

const Runtime = z.object({
  runtime: z.object({
    shortlist_k: z.number(),
    shortlist_expand_k: z.number(),
    always_offer: z.array(z.string()),
    max_steps: z.number(),
    context_budget_tokens: z.number(),
    rows_in_context_cap: z.number(),
    sandbox: z.object({ timeout_ms: z.number(), memory_mb: z.number(), max_output_bytes: z.number() }),
    cache: z.object({ ttl_hours: z.number() }),
    router: z.object({
      tiers: z.array(z.string()),
      cost_weight: z.number(),
      discount: z.number(),
      prior: z.tuple([z.number(), z.number()]),
      latency_slo_ms: z.number(),
      judge_rate: z.record(z.number()),
      judge_tier: z.string(),
    }),
    breaker: z.object({ failures_to_open: z.number(), open_seconds: z.number(), stale_ok_hours: z.number() }),
    outbox: z.object({ retry_minutes: z.number(), give_up_hours: z.number() }),
    event_hold_minutes: z.number(),
  }),
  actions: z.record(ActionPolicy),
  designs: z.record(z.record(z.unknown())),
});
export type RuntimeSettings = z.infer<typeof Runtime>["runtime"];
export type ActionPolicies = Record<string, ActionPolicyKind>;

function load<T>(file: string, schema: z.ZodType<T>): T {
  return schema.parse(parse(readFileSync(repoPath("configs", file), "utf8")));
}

export function loadWorld(): WorldConfig {
  return load("world.yml", World);
}

export function loadModels(): ModelsConfig {
  return load("models.yml", Models);
}

export function loadRuntime(): { settings: RuntimeSettings; actions: ActionPolicies; designs: Design[] } {
  const raw = load("runtime.yml", Runtime);
  const designs: Design[] = [];
  const resolved = new Map<string, Record<string, unknown>>();
  for (const [name, spec] of Object.entries(raw.designs)) {
    const baseName = spec.base as string | undefined;
    const base = baseName ? resolved.get(baseName) : {};
    if (baseName && !base) throw new Error(`design ${name}: base ${baseName} must be declared before it`);
    const merged = { ...base, ...spec };
    delete merged.base;
    resolved.set(name, merged);
    designs.push({ ...DesignFlags.parse(merged), name });
  }
  return { settings: raw.runtime, actions: raw.actions, designs };
}
