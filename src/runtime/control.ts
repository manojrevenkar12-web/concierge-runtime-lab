// Control loops around the agent: what each action may do (policy), which model tier to use
// (Thompson sampling with forgetting, so it follows provider drift), and what to do when a
// connected system is down (circuit breakers and an outbox for writes).

import type { ActionPolicies, RuntimeSettings } from "../config.js";
import { Rng } from "../lib/random.js";
import type { Category } from "./routing.js";
import type { Minutes, ToolCall } from "./types.js";

// ---- action policy -------------------------------------------------------------------------

export type PolicyDecision = "execute" | "approval" | "blocked";

export function decideAction(
  tool: string,
  args: Record<string, unknown>,
  policies: ActionPolicies,
  context: { source: "chat" | "event"; isPrivilegedGroup: (g: string) => boolean },
): PolicyDecision {
  const p = policies[tool];
  if (p === undefined || p === "auto") return "execute";
  if (p === "blocked") return "blocked";
  if (p === "event_only") return context.source === "event" ? "execute" : "blocked";
  if (p === "by_app") return context.isPrivilegedGroup(String(args.group)) ? "approval" : "execute";
  return "blocked";
}

// ---- model routing -------------------------------------------------------------------------

export type RouterMode = "fixed_small" | "fixed_medium" | "fixed_large" | "cascade" | "thompson";

interface Arm {
  a: number;
  b: number;
  cost: number;
  n: number;
}

export class TierRouter {
  private readonly arms = new Map<string, Arm>();
  private readonly rng: Rng;
  readonly log: { at: Minutes; category: Category; tier: string }[] = [];

  constructor(
    readonly mode: RouterMode,
    private readonly s: RuntimeSettings["router"],
    seed: string,
  ) {
    this.rng = new Rng(`router:${seed}`);
  }

  private arm(category: Category, tier: string): Arm {
    const k = `${category}|${tier}`;
    let a = this.arms.get(k);
    if (!a) {
      a = { a: this.s.prior[0], b: this.s.prior[1], cost: 0, n: 0 };
      this.arms.set(k, a);
    }
    return a;
  }

  choose(category: Category, at: Minutes): string {
    let tier: string;
    if (this.mode === "fixed_small" || this.mode === "cascade") tier = "small";
    else if (this.mode === "fixed_medium") tier = "medium";
    else if (this.mode === "fixed_large") tier = "large";
    else {
      let best = -Infinity;
      tier = this.s.tiers[0] as string;
      for (const t of this.s.tiers) {
        const arm = this.arm(category, t);
        const score = this.rng.beta(arm.a, arm.b) - this.s.cost_weight * arm.cost;
        if (score > best) {
          best = score;
          tier = t;
        }
      }
    }
    this.log.push({ at, category, tier });
    return tier;
  }

  escalate(tier: string): string | null {
    if (this.mode !== "cascade" && this.mode !== "thompson") return null;
    const i = this.s.tiers.indexOf(tier);
    return i >= 0 && i + 1 < this.s.tiers.length ? (this.s.tiers[i + 1] as string) : null;
  }

  // Only signals the runtime can observe: checks passed, the person did not flag the reply, on time.
  update(category: Category, tier: string, success: boolean, costUsd: number): void {
    if (this.mode !== "thompson") return;
    const g = this.s.discount;
    for (const t of this.s.tiers) {
      const arm = this.arm(category, t);
      arm.a = this.s.prior[0] + g * (arm.a - this.s.prior[0]);
      arm.b = this.s.prior[1] + g * (arm.b - this.s.prior[1]);
    }
    const arm = this.arm(category, tier);
    if (success) arm.a += 1;
    else arm.b += 1;
    arm.n += 1;
    arm.cost = arm.n === 1 ? costUsd : 0.9 * arm.cost + 0.1 * costUsd;
  }

  snapshot(): Record<string, { mean: number; cost: number; n: number }> {
    const out: Record<string, { mean: number; cost: number; n: number }> = {};
    for (const [k, v] of this.arms) out[k] = { mean: v.a / (v.a + v.b), cost: v.cost, n: v.n };
    return out;
  }
}

// ---- breakers and outbox -------------------------------------------------------------------

export class Breakers {
  private readonly state = new Map<string, { failures: number; openUntil: Minutes }>();

  constructor(private readonly s: RuntimeSettings["breaker"]) {}

  allow(system: string, at: Minutes): boolean {
    const st = this.state.get(system);
    return !st || st.openUntil <= at; // after the open period one call is let through (half-open)
  }

  success(system: string): void {
    this.state.delete(system);
  }

  failure(system: string, at: Minutes): void {
    const st = this.state.get(system) ?? { failures: 0, openUntil: 0 };
    st.failures += 1;
    if (st.failures >= this.s.failures_to_open) st.openUntil = at + this.s.open_seconds / 60;
    this.state.set(system, st);
  }

  isOpen(system: string, at: Minutes): boolean {
    return !this.allow(system, at);
  }
}

export interface OutboxItem {
  id: string;
  call: ToolCall;
  actAs: string;
  idempotencyKey: string;
  queuedAt: Minutes;
  nextTry: Minutes;
  messageId: string;
  status: "queued" | "done" | "given_up";
  doneAt?: Minutes;
}

export class Outbox {
  readonly items: OutboxItem[] = [];

  add(item: Omit<OutboxItem, "status" | "nextTry">, retryMinutes: number): OutboxItem {
    const full: OutboxItem = { ...item, status: "queued", nextTry: item.queuedAt + retryMinutes };
    this.items.push(full);
    return full;
  }

  due(at: Minutes): OutboxItem[] {
    return this.items.filter((i) => i.status === "queued" && i.nextTry <= at);
  }
}
