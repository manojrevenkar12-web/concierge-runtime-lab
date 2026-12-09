// Reply and tool-result caches. A cache is the easiest place to leak one employee's data to another,
// so the "scoped" key carries the person, their permission fingerprint and the data versions the
// entry was built from. The "identity" key is the common build: the identity the call ran as plus
// the normalised question. That is safe until a published agent runs as its publisher.

import { stableHash } from "../lib/text.js";
import type { Minutes } from "./types.js";

export interface CacheStore<V> {
  get(key: string, now: Minutes): Promise<V | undefined>;
  set(key: string, value: V, now: Minutes, ttlMinutes: number): Promise<void>;
}

export class MemoryCache<V> implements CacheStore<V> {
  private readonly entries = new Map<string, { value: V; expires: Minutes }>();

  async get(key: string, now: Minutes): Promise<V | undefined> {
    const e = this.entries.get(key);
    if (!e) return undefined;
    if (e.expires <= now) {
      this.entries.delete(key);
      return undefined;
    }
    return e.value;
  }

  async set(key: string, value: V, now: Minutes, ttlMinutes: number): Promise<void> {
    this.entries.set(key, { value, expires: now + ttlMinutes });
  }

  get size(): number {
    return this.entries.size;
  }
}

export const normalise = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, "")
    .replace(/\s+/g, " ")
    .trim();

export function replyCacheKey(
  mode: "identity" | "scoped",
  text: string,
  scope: { fingerprint: string; userId: string; versions: string[] },
): string {
  if (mode === "identity") return `reply:${stableHash(`${scope.userId}|${normalise(text)}`)}`;
  return `reply:${stableHash([normalise(text), scope.userId, scope.fingerprint, ...scope.versions].join("|"))}`;
}

export function toolCacheKey(
  tool: string,
  args: Record<string, unknown>,
  actAs: string,
  fingerprint: string,
): string {
  return `tool:${stableHash([tool, JSON.stringify(args), actAs, fingerprint].join("|"))}`;
}
