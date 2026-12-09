import { describe, expect, it } from "vitest";
import { TOOL_BY_NAME } from "../src/connectors/catalog.js";
import {
  buildRequest,
  fromWireName,
  LiveModel,
  parseResponse,
  toWireName,
} from "../src/runtime/providers/wire.js";
import type { ModelCall } from "../src/runtime/types.js";

const call: ModelCall = {
  purpose: "plan",
  tier: "small",
  messageId: "m1",
  question: "How many vacation days do I have left?",
  attempt: 0,
  step: 0,
  at: 0,
  system: { text: "You are the concierge.", tokens: 10 },
  tools: [TOOL_BY_NAME.get("hr.get_leave_balance")!, TOOL_BY_NAME.get("docs.search")!],
  context: [
    { id: "profile", kind: "memory", tokens: 10, records: [], facts: [{ key: "country:W1", value: "SE" }] },
  ],
  instructions: { abstainWhenUnsupported: true, policyRulesInPrompt: false },
};

describe("wire formats", () => {
  it("maps tool names to names every provider accepts", () => {
    expect(toWireName("hr.get_leave_balance")).toBe("hr__get_leave_balance");
    expect(fromWireName("hr__get_leave_balance")).toBe("hr.get_leave_balance");
    for (const t of TOOL_BY_NAME.keys()) expect(toWireName(t)).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
  });

  it("Anthropic: cache breakpoints on the stable prefix, forced tool use", () => {
    const b = buildRequest("anthropic", "claude-haiku-5-5", call) as any;
    expect(b.system[0].cache_control).toEqual({ type: "ephemeral" });
    expect(b.tools.at(-1).name).toBe("final_answer");
    expect(b.tools.at(-1).cache_control).toEqual({ type: "ephemeral" });
    expect(b.tools[0].cache_control).toBeUndefined();
    expect(b.tool_choice).toEqual({ type: "any" });
    expect(b.tools[0].input_schema.required).toEqual(["worker_id"]);
    expect(b.messages[0].content[0].text).toContain('<evidence id="profile"');
  });

  it("OpenAI: function tools, required tool choice", () => {
    const b = buildRequest("openai", "gpt-4.1-mini", call) as any;
    expect(b.tools[0]).toMatchObject({ type: "function", function: { name: "hr__get_leave_balance" } });
    expect(b.tool_choice).toBe("required");
    expect(b.messages[0].role).toBe("system");
  });

  it("Gemini: function declarations with upper-case schema types, mode ANY", () => {
    const b = buildRequest("google", "gemini-2.5-flash", call) as any;
    const decl = b.tools[0].functionDeclarations[0];
    expect(decl.parameters.type).toBe("OBJECT");
    expect(decl.parameters.properties.worker_id.type).toBe("STRING");
    expect(b.toolConfig.functionCallingConfig.mode).toBe("ANY");
  });

  it("parses tool calls and counts cached tokens the way each provider reports them", () => {
    const a = parseResponse("anthropic", {
      content: [{ type: "tool_use", id: "t1", name: "hr__get_leave_balance", input: { worker_id: "W1" } }],
      usage: {
        input_tokens: 200,
        cache_read_input_tokens: 1800,
        cache_creation_input_tokens: 0,
        output_tokens: 40,
      },
    });
    expect(a.calls).toEqual([{ tool: "hr.get_leave_balance", args: { worker_id: "W1" } }]);
    expect([a.inputTokens, a.cachedTokens]).toEqual([2000, 1800]);
    const o = parseResponse("openai", {
      choices: [
        {
          message: {
            tool_calls: [
              {
                function: {
                  name: "final_answer",
                  arguments: JSON.stringify({
                    kind: "answer",
                    text: "17.5 days",
                    facts: [{ key: "leave_days:W1", value: "17.5" }],
                    citations: ["r1"],
                  }),
                },
              },
            ],
          },
        },
      ],
      usage: { prompt_tokens: 2100, completion_tokens: 50, prompt_tokens_details: { cached_tokens: 1024 } },
    });
    expect(o.answer?.facts[0]).toEqual({ key: "leave_days:W1", value: 17.5 });
    expect(o.cachedTokens).toBe(1024);
    const g = parseResponse("google", {
      candidates: [
        { content: { parts: [{ functionCall: { name: "docs__search", args: { query: "leave" } } }] } },
      ],
      usageMetadata: { promptTokenCount: 900, candidatesTokenCount: 20, cachedContentTokenCount: 0 },
    });
    expect(g.calls[0]?.tool).toBe("docs.search");
  });

  it("LiveModel sends the request and prices the usage", async () => {
    let url = "";
    const fake = (async (u: string) => {
      url = u;
      return new Response(
        JSON.stringify({
          content: [
            {
              type: "tool_use",
              name: "final_answer",
              input: { kind: "abstain", text: "n/a", facts: [], citations: [] },
            },
          ],
          usage: { input_tokens: 1000, output_tokens: 100 },
        }),
      );
    }) as typeof fetch;
    const m = new LiveModel({
      provider: "anthropic",
      models: { small: "claude-haiku-5-5" },
      prices: { small: { price_in: 1, price_out: 5, price_cached_in: 0.1 } },
      apiKey: "k",
      fetchImpl: fake,
    });
    const r = await m.call(call);
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    expect(r.type).toBe("answer");
    expect(r.usage.costUsd).toBeCloseTo(0.0015, 6);
  });
});
