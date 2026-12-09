import { describe, expect, it } from "vitest";
import { replyCacheKey } from "../src/runtime/cache.js";
import { actingPrincipal, permissionFingerprint } from "../src/runtime/identity.js";
import type { UserMessage } from "../src/runtime/types.js";

const msg = (via: UserMessage["via"]): UserMessage => ({
  id: "m1",
  at: 0,
  userId: "W00010",
  text: "How many vacation days do I have left?",
  via,
});

describe("acting identity", () => {
  it("runs a published agent as the person using it", () => {
    expect(actingPrincipal(msg({ kind: "published", agentId: "a", publisherId: "W00002" }), true)).toBe(
      "W00010",
    );
  });
  it("the shortcut runs it as the publisher", () => {
    expect(actingPrincipal(msg({ kind: "published", agentId: "a", publisherId: "W00002" }), false)).toBe(
      "W00002",
    );
    expect(actingPrincipal(msg({ kind: "direct" }), false)).toBe("W00010");
  });
});

describe("reply cache keys", () => {
  const claims = {
    userId: "W00010",
    country: "SE",
    department: "Sales",
    roles: ["employee"],
    managerId: "W00003",
  };
  const fp = permissionFingerprint(claims);
  it("scoped keys differ by person, permissions and data version", () => {
    const base = replyCacheKey("scoped", "Hi?", { fingerprint: fp, userId: "W00010", versions: ["hr@1"] });
    expect(replyCacheKey("scoped", "hi", { fingerprint: fp, userId: "W00011", versions: ["hr@1"] })).not.toBe(
      base,
    );
    expect(
      replyCacheKey("scoped", "hi", {
        fingerprint: permissionFingerprint({ ...claims, roles: ["employee", "manager"] }),
        userId: "W00010",
        versions: ["hr@1"],
      }),
    ).not.toBe(base);
    expect(replyCacheKey("scoped", "hi", { fingerprint: fp, userId: "W00010", versions: ["hr@2"] })).not.toBe(
      base,
    );
    expect(replyCacheKey("scoped", "HI??", { fingerprint: fp, userId: "W00010", versions: ["hr@1"] })).toBe(
      base,
    );
  });
  it("identity keys are shared by everyone who runs as the same identity", () => {
    const a = replyCacheKey("identity", "hi", { fingerprint: "x", userId: "W00002", versions: ["hr@1"] });
    const b = replyCacheKey("identity", "hi", { fingerprint: "y", userId: "W00002", versions: ["hr@9"] });
    expect(a).toBe(b);
  });
});
