// Tool routing and request classification. A model offered 180 tool definitions pays for all of
// them in every call and picks the wrong one more often; the shortlist ranks tools by their
// descriptions against the request and offers the top k, widening once if the model finds none.

import type { ActionPolicies } from "../config.js";
import { ALL_TOOLS, type ToolSpec } from "../connectors/catalog.js";
import { Bm25 } from "../lib/text.js";

export const SANDBOX_TOOL: ToolSpec = {
  name: "sandbox.run_js",
  system: "sandbox",
  kind: "read",
  description:
    "Run a JavaScript program over a dataset returned by an earlier tool. The rows are bound to `rows`; assign the answer to `result` as an object of named numbers.",
  params: {
    dataset: { type: "string", description: "Dataset id from an earlier tool result", required: true },
    code: { type: "string", description: "Program body", required: true },
  },
};

export type Category = "lookup" | "policy" | "analytics" | "action" | "other";

const CATEGORY_HINTS: Record<Category, string> = {
  lookup: "worker leave balance salary compensation expense approver pending",
  policy: "policy documents handbook entitlement",
  analytics: "list rows overtime expenses reporting line date range",
  action: "request book access group add",
  other: "",
};

export function classify(text: string): Category {
  const t = text.toLowerCase();
  if (/(per person|per month|by month|break down|average|overtime|travel spend|travel expenses)/.test(t))
    return "analytics";
  if (/(book me|book it|access to|give me|set it up|raise my|update my|change my|take vacation)/.test(t))
    return "action";
  if (
    /(policy|entitlement|parental|budget|salary band|pay range|restructuring|organisation changes|close|per year|annual leave)/.test(
      t,
    )
  )
    return "policy";
  if (/(vacation days|leave balance|holiday|salary|earn|expense|approv|pending)/.test(t)) return "lookup";
  return "other";
}

export class ToolRouter {
  private readonly index: Bm25;
  private readonly chatTools: ToolSpec[];

  constructor(
    private readonly policies: ActionPolicies,
    private readonly hideDisallowed: boolean,
    private readonly withSandbox: boolean,
  ) {
    this.chatTools = ALL_TOOLS.filter(
      (t) => !this.hideDisallowed || !["blocked", "event_only"].includes(this.policies[t.name] ?? "auto"),
    );
    this.index = new Bm25(
      this.chatTools.map((t) => ({ id: t.name, text: `${t.name.replace(/[._]/g, " ")} ${t.description}` })),
    );
  }

  all(): ToolSpec[] {
    return this.withSandbox ? [...this.chatTools, SANDBOX_TOOL] : this.chatTools;
  }

  shortlist(text: string, category: Category, k: number, always: string[] = []): ToolSpec[] {
    const hits = this.index.search(`${text} ${CATEGORY_HINTS[category]}`, k);
    const byName = new Map(this.chatTools.map((t) => [t.name, t]));
    const names = new Set([...hits.map((h) => h.id), ...always]);
    const tools = [...names].map((n) => byName.get(n)).filter((t): t is ToolSpec => !!t);
    tools.sort((a, b) => a.name.localeCompare(b.name)); // stable order keeps the prompt prefix cacheable
    if (this.withSandbox && category === "analytics") tools.push(SANDBOX_TOOL);
    return tools;
  }
}
