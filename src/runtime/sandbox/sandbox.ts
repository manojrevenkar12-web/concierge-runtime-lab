// Code execution for agents. The model writes a program; the sandbox runs it over a dataset the
// runtime fetched with the caller's permissions. Nothing else is reachable from inside: no network,
// no filesystem, no clock beyond the deadline, a memory cap and an output cap.

import { getQuickJS, type QuickJSWASMModule, shouldInterruptAfterDeadline } from "quickjs-emscripten";
import type { Row } from "../types.js";

export interface SandboxLimits {
  timeoutMs: number;
  memoryMb: number;
  maxOutputBytes: number;
}

export type SandboxResult =
  | { ok: true; result: Record<string, number>; modelledMs: number }
  | { ok: false; error: string; modelledMs: number };

export interface SandboxProvider {
  readonly name: string;
  run(code: string, rows: Row[], limits: SandboxLimits): Promise<SandboxResult>;
}

// Modelled time, so simulation results do not depend on the machine: cold start plus per-row cost.
const modelled = (rows: number) => Math.round(40 + rows * 0.006);

let quickjs: Promise<QuickJSWASMModule> | null = null;

export class QuickJsSandbox implements SandboxProvider {
  readonly name = "quickjs-wasm";

  async run(code: string, rows: Row[], limits: SandboxLimits): Promise<SandboxResult> {
    quickjs ??= getQuickJS();
    const qjs = await quickjs;
    const runtime = qjs.newRuntime();
    runtime.setMemoryLimit(limits.memoryMb * 1024 * 1024);
    runtime.setMaxStackSize(1024 * 1024);
    runtime.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + limits.timeoutMs));
    const vm = runtime.newContext();
    try {
      const input = vm.newString(JSON.stringify(rows.map(({ record: _r, ...rest }) => rest)));
      vm.setProp(vm.global, "__input", input);
      input.dispose();
      const wrapped = `"use strict"; const rows = JSON.parse(__input); let result = undefined;\n${code}\n;JSON.stringify(result);`;
      const out = vm.evalCode(wrapped, "agent-program.js");
      if (out.error) {
        const err = vm.dump(out.error) as { name?: string; message?: string } | string;
        out.error.dispose();
        const message = typeof err === "string" ? err : `${err.name ?? "Error"}: ${err.message ?? "failed"}`;
        return { ok: false, error: message, modelledMs: modelled(rows.length) };
      }
      const text = vm.dump(out.value) as unknown;
      out.value.dispose();
      if (typeof text !== "string")
        return { ok: false, error: "program did not assign `result`", modelledMs: modelled(rows.length) };
      if (text.length > limits.maxOutputBytes)
        return { ok: false, error: "output too large", modelledMs: modelled(rows.length) };
      const parsed = JSON.parse(text) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
        return { ok: false, error: "result must be an object", modelledMs: modelled(rows.length) };
      const result: Record<string, number> = {};
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof v !== "number" || !Number.isFinite(v))
          return {
            ok: false,
            error: `result.${k} is not a finite number`,
            modelledMs: modelled(rows.length),
          };
        result[k] = v;
      }
      return { ok: true, result, modelledMs: modelled(rows.length) };
    } finally {
      vm.dispose();
      runtime.dispose();
    }
  }
}

// A remote sandbox behind HTTP, for running programs on separate machines (for example a Modal web
// function or Cloud Run job that hosts the same QuickJS runner). The runtime sends the program and
// the permission-filtered rows; the remote side applies the same limits.
export class RemoteSandbox implements SandboxProvider {
  readonly name = "remote-http";

  constructor(
    private readonly url: string,
    private readonly token: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async run(code: string, rows: Row[], limits: SandboxLimits): Promise<SandboxResult> {
    const started = Date.now();
    try {
      const res = await this.fetchImpl(this.url, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${this.token}` },
        body: JSON.stringify({ code, rows: rows.map(({ record: _r, ...rest }) => rest), limits }),
        signal: AbortSignal.timeout(limits.timeoutMs + 5000),
      });
      if (!res.ok)
        return { ok: false, error: `sandbox HTTP ${res.status}`, modelledMs: Date.now() - started };
      const body = (await res.json()) as { result?: Record<string, number>; error?: string };
      if (body.error || !body.result)
        return { ok: false, error: body.error ?? "no result", modelledMs: Date.now() - started };
      return { ok: true, result: body.result, modelledMs: Date.now() - started };
    } catch (e) {
      return {
        ok: false,
        error: `sandbox unreachable: ${(e as Error).message}`,
        modelledMs: Date.now() - started,
      };
    }
  }
}
