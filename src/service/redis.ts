// Redis-backed caches. Keys arrive already scoped by the runtime (person, permission fingerprint,
// data versions); Redis only adds expiry.

import type { Redis } from "ioredis";
import type { CacheStore } from "../runtime/cache.js";
import type { Minutes } from "../runtime/types.js";

export class RedisCache<V> implements CacheStore<V> {
  constructor(
    private readonly redis: Redis,
    private readonly prefix = "crl:",
  ) {}

  async get(key: string, _now: Minutes): Promise<V | undefined> {
    const raw = await this.redis.get(this.prefix + key);
    return raw ? (JSON.parse(raw) as V) : undefined;
  }

  async set(key: string, value: V, _now: Minutes, ttlMinutes: number): Promise<void> {
    await this.redis.set(
      this.prefix + key,
      JSON.stringify(value),
      "EX",
      Math.max(1, Math.round(ttlMinutes * 60)),
    );
  }
}
