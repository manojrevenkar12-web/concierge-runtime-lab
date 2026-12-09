// Per-person memory: small stable facts (country, department, manager) learned from earlier runs so
// the agent does not look them up every time. Keyed by the person, never by the agent.

import { estimateTokens } from "../lib/text.js";
import type { ContextItem, Fact, Minutes } from "./types.js";

const REMEMBER = new Set(["country", "department", "cost_centre", "manager_id"]);

export class PersonMemory {
  private readonly facts = new Map<string, { facts: Fact[]; at: Minutes }>();

  constructor(private readonly ttlMinutes = 7 * 1440) {}

  learn(userId: string, facts: Fact[], at: Minutes): void {
    const keep = facts.filter(
      (f) => REMEMBER.has(f.key.split(":")[0] as string) && f.key.endsWith(`:${userId}`),
    );
    if (!keep.length) return;
    const prev = this.facts.get(userId)?.facts ?? [];
    const merged = new Map(prev.map((f) => [f.key, f]));
    for (const f of keep) merged.set(f.key, f);
    this.facts.set(userId, { facts: [...merged.values()], at });
  }

  recall(userId: string, at: Minutes): ContextItem | undefined {
    const m = this.facts.get(userId);
    if (!m || at - m.at > this.ttlMinutes) return undefined;
    const text = m.facts.map((f) => `${f.key}=${f.value}`).join("; ");
    return {
      id: `mem:${userId}`,
      kind: "memory",
      tokens: estimateTokens(text) + 12,
      records: [`worker:${userId}`],
      facts: m.facts,
    };
  }
}
