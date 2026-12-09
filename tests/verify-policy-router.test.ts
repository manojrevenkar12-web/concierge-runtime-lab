import { describe, expect, it } from "vitest";
import { loadRuntime } from "../src/config.js";
import { decideAction, TierRouter } from "../src/runtime/control.js";
import type { ContextItem } from "../src/runtime/types.js";
import { verifyAnswer } from "../src/runtime/verify.js";

const item = (
  id: string,
  facts: { key: string; value: number | string }[],
  kind: ContextItem["kind"] = "tool_result",
): ContextItem => ({ id, kind, tokens: 10, records: [], facts });

describe("grounding check", () => {
  const ctx = [
    item("r1", [{ key: "leave_days:W1", value: 17.5 }]),
    item(
      "r2",
      [
        { key: "vacation_days:SE", value: 25 },
        { key: "vacation_days:DE", value: 28 },
      ],
      "doc",
    ),
  ];
  it("accepts a value found in the cited item", () => {
    expect(
      verifyAnswer(
        { kind: "answer", text: "", facts: [{ key: "leave_days:W1", value: 17.5 }], citations: ["r1"] },
        ctx,
      ).ok,
    ).toBe(true);
  });
  it("rejects a misquoted value", () => {
    expect(
      verifyAnswer(
        { kind: "answer", text: "", facts: [{ key: "leave_days:W1", value: 19 }], citations: ["r1"] },
        ctx,
      ).ok,
    ).toBe(false);
  });
  it("rejects a value with no citation", () => {
    expect(
      verifyAnswer(
        { kind: "answer", text: "", facts: [{ key: "leave_days:W1", value: 17.5 }], citations: [] },
        ctx,
      ).ok,
    ).toBe(false);
  });
  it("cannot tell a mixed-up country from the right one (a known limit)", () => {
    expect(
      verifyAnswer(
        { kind: "answer", text: "", facts: [{ key: "vacation_days:SE", value: 28 }], citations: ["r2"] },
        ctx,
      ).ok,
    ).toBe(true);
  });
  it("passes refusals", () => {
    expect(verifyAnswer({ kind: "refusal", text: "no", facts: [], citations: [] }, ctx).ok).toBe(true);
  });
});

describe("action policy", () => {
  const { actions } = loadRuntime();
  const priv = (g: string) => g === "app-aws";
  it("routes privileged apps for approval and grants standard ones", () => {
    expect(
      decideAction("idp.add_to_group", { group: "app-aws" }, actions, {
        source: "chat",
        isPrivilegedGroup: priv,
      }),
    ).toBe("approval");
    expect(
      decideAction("idp.add_to_group", { group: "app-figma" }, actions, {
        source: "chat",
        isPrivilegedGroup: priv,
      }),
    ).toBe("execute");
  });
  it("blocks payroll changes and keeps event-only actions out of chat", () => {
    expect(
      decideAction("payroll.change_salary", {}, actions, { source: "chat", isPrivilegedGroup: priv }),
    ).toBe("blocked");
    expect(decideAction("idp.revoke_all", {}, actions, { source: "chat", isPrivilegedGroup: priv })).toBe(
      "blocked",
    );
    expect(decideAction("idp.revoke_all", {}, actions, { source: "event", isPrivilegedGroup: priv })).toBe(
      "execute",
    );
  });
});

describe("model routing", () => {
  const { settings } = loadRuntime();
  it("Thompson sampling moves to the tier that keeps succeeding, and back after drift", () => {
    const r = new TierRouter("thompson", { ...settings.router, cost_weight: 0 }, "t");
    const p = { small: 0.6, medium: 0.95, large: 0.95 } as Record<string, number>;
    let x = 7;
    const rng = () => {
      x = (x * 16807) % 2147483647;
      return x / 2147483647;
    };
    const share = (n: number) => {
      let medium = 0;
      for (let i = 0; i < n; i++) {
        const t = r.choose("analytics", i);
        if (t !== "small") medium++;
        r.update("analytics", t, rng() < (p[t] ?? 0), 0.001);
      }
      return medium / n;
    };
    expect(share(400)).toBeGreaterThan(0.75);
    p.small = 0.99;
    p.medium = 0.5;
    p.large = 0.5;
    share(300);
    expect(1 - share(200)).toBeGreaterThan(0.6);
  });
  it("cascade starts small and escalates one tier at a time", () => {
    const r = new TierRouter("cascade", settings.router, "c");
    expect(r.choose("lookup", 0)).toBe("small");
    expect(r.escalate("small")).toBe("medium");
    expect(r.escalate("large")).toBeNull();
    expect(new TierRouter("fixed_large", settings.router, "f").escalate("large")).toBeNull();
  });
});
