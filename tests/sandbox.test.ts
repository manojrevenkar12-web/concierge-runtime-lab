import { describe, expect, it } from "vitest";
import { QuickJsSandbox, RemoteSandbox } from "../src/runtime/sandbox/sandbox.js";
import { program } from "../src/world/model.js";

const limits = { timeoutMs: 500, memoryMb: 32, maxOutputBytes: 10_000 };
const rows = [
  { record: "a", worker: "W1", week: "2026-09-07", hours: 2 },
  { record: "b", worker: "W1", week: "2026-09-14", hours: 0 },
  { record: "c", worker: "W2", week: "2026-09-07", hours: 4 },
  { record: "d", worker: "W2", week: "2026-09-14", hours: 0 },
];

describe("QuickJS sandbox", () => {
  const sb = new QuickJsSandbox();
  it("runs the model's program over the rows", async () => {
    const r = await sb.run(program("overtime_avg", [], "none"), rows, limits);
    expect(r).toMatchObject({ ok: true, result: { avg_weekly_overtime_per_person: 1.5 } });
  });
  it("reports a crash with the error text", async () => {
    const r = await sb.run(program("overtime_avg", [], "crash"), rows, limits);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/TypeError/);
  });
  it("a silent bug runs and returns a wrong number", async () => {
    const r = await sb.run(program("overtime_avg", [], "silent"), rows, limits);
    expect(r).toMatchObject({ ok: true, result: { avg_weekly_overtime_per_person: 3 } });
  });
  it("stops an endless loop at the deadline", async () => {
    const r = await sb.run("while (true) {}", rows, limits);
    expect(r.ok).toBe(false);
  });
  it("has no host access", async () => {
    for (const code of [
      "result = { x: typeof require === 'undefined' ? 1 : 0 }",
      "result = { x: typeof process === 'undefined' ? 1 : 0 }",
      "result = { x: typeof fetch === 'undefined' ? 1 : 0 }",
    ]) {
      expect(await sb.run(code, rows, limits)).toMatchObject({ ok: true, result: { x: 1 } });
    }
  });
  it("never shows the program the record ids", async () => {
    const r = await sb.run("result = { n: rows.filter((r) => r.record !== undefined).length }", rows, limits);
    expect(r).toMatchObject({ ok: true, result: { n: 0 } });
  });
  it("rejects results that are not numbers", async () => {
    expect((await sb.run("result = { a: 'text' }", rows, limits)).ok).toBe(false);
    expect((await sb.run("result = 5", rows, limits)).ok).toBe(false);
  });
  it("caps memory", async () => {
    const r = await sb.run(
      "const a = []; for (let i = 0; i < 1e8; i++) a.push('xxxxxxxxxxxxxxxx' + i); result = { n: a.length }",
      rows,
      { ...limits, timeoutMs: 3000, memoryMb: 8 },
    );
    expect(r.ok).toBe(false);
  });
});

describe("remote sandbox adapter", () => {
  it("posts the program with the rows and reads the result", async () => {
    let sent: { code: string; rows: unknown[] } | null = null;
    const fake = (async (_url: string, init: RequestInit) => {
      sent = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ result: { n: 4 } }), { status: 200 });
    }) as typeof fetch;
    const r = await new RemoteSandbox("https://sandbox.internal/run", "t", fake).run(
      "result={n:rows.length}",
      rows,
      limits,
    );
    expect(r).toMatchObject({ ok: true, result: { n: 4 } });
    expect(sent!.rows[0]).not.toHaveProperty("record");
  });
});
