// Grounding check. Every fact in a reply must be found, with the same value, in an item the reply
// cites. Facts derived from rows (a sum, an average) can only be checked for citing the rows; the
// sandbox exists so those numbers come from a program instead of the model's arithmetic.

import type { AnswerPayload, ContextItem, Fact } from "./types.js";

const same = (a: Fact["value"], b: Fact["value"]) =>
  typeof a === "number" && typeof b === "number"
    ? Math.abs(a - b) <= Math.max(0.01, Math.abs(b) * 0.005)
    : a === b;

export function verifyAnswer(
  answer: AnswerPayload,
  context: ContextItem[],
): { ok: boolean; unsupported: string[] } {
  if (answer.kind !== "answer") return { ok: true, unsupported: [] };
  const byId = new Map(context.map((c) => [c.id, c]));
  const cited = answer.citations.map((id) => byId.get(id)).filter((c): c is ContextItem => !!c);
  const unsupported: string[] = [];
  for (const f of answer.facts) {
    // Like a span check on text: the value must appear in a cited source (it cannot tell which person
    // or country the source was about, which is how mixed-up answers still pass).
    const supported = cited.some((c) => c.facts.some((g) => same(f.value, g.value)));
    const derivedFromRows =
      cited.some((c) => c.kind === "rows" && c.rows !== undefined) &&
      !context.some((c) => c.facts.some((g) => g.key === f.key));
    if (!supported && !derivedFromRows) unsupported.push(f.key);
  }
  if (answer.facts.length === 0 && answer.citations.length === 0) unsupported.push("(no evidence)");
  return { ok: unsupported.length === 0, unsupported };
}
