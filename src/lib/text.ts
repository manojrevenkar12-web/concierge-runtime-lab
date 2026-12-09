// Small text utilities: a token estimate (about four characters per token, the usual rule of
// thumb for English with BPE tokenizers), tokenisation for search, and an Okapi BM25 index.

export function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

const STOP = new Set(
  "a an and are as at be by can do does for from has have how i in is it me my of on or our please the to what when where which who why will with you your".split(
    " ",
  ),
);

export function terms(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9_.\s-]/g, " ")
    .split(/[\s._-]+/)
    .filter((t) => t.length > 1 && !STOP.has(t))
    .map((t) => (t.length > 4 && t.endsWith("s") ? t.slice(0, -1) : t));
}

export interface Bm25Doc {
  id: string;
  text: string;
}

export class Bm25 {
  private readonly docs: { id: string; tf: Map<string, number>; len: number }[] = [];
  private readonly df = new Map<string, number>();
  private avgLen = 0;

  constructor(
    docs: Bm25Doc[],
    private readonly k1 = 1.2,
    private readonly b = 0.75,
  ) {
    let total = 0;
    for (const d of docs) {
      const ts = terms(d.text);
      const tf = new Map<string, number>();
      for (const t of ts) tf.set(t, (tf.get(t) ?? 0) + 1);
      for (const t of tf.keys()) this.df.set(t, (this.df.get(t) ?? 0) + 1);
      this.docs.push({ id: d.id, tf, len: ts.length });
      total += ts.length;
    }
    this.avgLen = this.docs.length ? total / this.docs.length : 0;
  }

  search(query: string, k: number, allow?: (id: string) => boolean): { id: string; score: number }[] {
    const q = [...new Set(terms(query))];
    const n = this.docs.length;
    const out: { id: string; score: number }[] = [];
    for (const d of this.docs) {
      if (allow && !allow(d.id)) continue;
      let s = 0;
      for (const t of q) {
        const f = d.tf.get(t);
        if (!f) continue;
        const df = this.df.get(t) ?? 0;
        const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));
        s += (idf * f * (this.k1 + 1)) / (f + this.k1 * (1 - this.b + (this.b * d.len) / (this.avgLen || 1)));
      }
      if (s > 0) out.push({ id: d.id, score: s });
    }
    out.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
    return out.slice(0, k);
  }
}

export function stableHash(value: unknown): string {
  const text = typeof value === "string" ? value : JSON.stringify(value, Object.keys(flatKeys(value)).sort());
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, "0") + (h1 >>> 0).toString(16).padStart(8, "0");
}

function flatKeys(value: unknown, acc: Record<string, true> = {}): Record<string, true> {
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      acc[k] = true;
      flatKeys(v, acc);
    }
  }
  return acc;
}
