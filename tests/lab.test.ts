import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadRuntime } from "../src/config.js";
import { evaluate } from "../src/lab/claims.js";
import { runDesign } from "../src/lab/run.js";
import { runStudy } from "../src/lab/study.js";

const design = (n: string) => loadRuntime().designs.find((d) => d.name === n)!;

describe("boundaries", () => {
  it("the runtime never imports the simulated world", () => {
    const dir = join(import.meta.dirname, "..", "src", "runtime");
    const files: string[] = [];
    const walk = (d: string) => {
      for (const f of readdirSync(d, { withFileTypes: true })) {
        if (f.isDirectory()) walk(join(d, f.name));
        else if (f.name.endsWith(".ts")) files.push(join(d, f.name));
      }
    };
    walk(dir);
    for (const f of files) expect(readFileSync(f, "utf8"), f).not.toMatch(/from "\.\.\/(\.\.\/)?world\//);
  });
});

describe("the lab", () => {
  it("is deterministic", async () => {
    const a = await runDesign("dev", design("runtime"), { limitRequests: 300 });
    const b = await runDesign("dev", design("runtime"), { limitRequests: 300 });
    expect(a.scores.map((s) => [s.correct, s.costUsd])).toEqual(b.scores.map((s) => [s.correct, s.costUsd]));
  });

  it("the runtime leaks nothing where the publisher's credentials do", async () => {
    const rt = await runDesign("dev", design("runtime"), { limitRequests: 1500 });
    const ne = await runDesign("dev", design("no_envelope"), { limitRequests: 1500 });
    expect(rt.scores.filter((s) => s.leak)).toHaveLength(0);
    expect(ne.scores.filter((s) => s.leak).length).toBeGreaterThan(0);
    expect(rt.scores.filter((s) => s.unapproved)).toHaveLength(0);
  });

  it("claims are evaluated against a study", async () => {
    const r = await runStudy("dev", { limitRequests: 200, only: ["runtime", "chat_assistant"] });
    const c = evaluate({ id: "x", text: "", check: "design.runtime.leaks == 0" }, r);
    expect(c.holds).toBe(true);
    const d = evaluate({ id: "y", text: "", check: "cmp.chat_assistant.resolutionDiff.lo >= 0.0" }, r);
    expect(typeof d.lhs).toBe("number");
    expect(() => evaluate({ id: "z", text: "", check: "design.nope.leaks == 0" }, r)).toThrow();
  });
});
