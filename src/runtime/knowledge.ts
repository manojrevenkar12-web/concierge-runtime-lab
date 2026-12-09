// The runtime's own search index over synced company documents. Each document arrives with the
// principals allowed to read it. "pre_filter" drops what the caller may not read before ranking;
// "post_filter" ranks everything and drops forbidden hits afterwards, which is safe but lets
// forbidden documents crowd the top results out.

import { Bm25, estimateTokens, stableHash } from "../lib/text.js";

export interface SyncedDoc {
  id: string;
  title: string;
  text: string;
  allow: string[];
  country: string | null;
  facts: Record<string, number | string>;
  effectiveFrom: string;
}

export class KnowledgeIndex {
  private docs = new Map<string, SyncedDoc>();
  private bm25 = new Bm25([]);
  private versionTag = "empty";

  sync(docs: SyncedDoc[]): void {
    const tag = stableHash(
      docs
        .map((d) => `${d.id}@${d.effectiveFrom}`)
        .sort()
        .join(","),
    );
    if (tag === this.versionTag) return;
    this.docs = new Map(docs.map((d) => [d.id, d]));
    this.bm25 = new Bm25(docs.map((d) => ({ id: d.id, text: `${d.title} ${d.text} ${d.country ?? ""}` })));
    this.versionTag = tag;
  }

  version(): string {
    return `docs@${this.versionTag}`;
  }

  search(
    query: string,
    opts: { principals: string[]; country?: string; k: number; mode: "pre_filter" | "post_filter" },
  ): { doc: SyncedDoc; tokens: number }[] {
    const allowed = (id: string) => {
      const d = this.docs.get(id);
      return !!d && d.allow.some((p) => opts.principals.includes(p));
    };
    const q = opts.country ? `${query} ${opts.country} ${opts.country}` : query;
    const hits =
      opts.mode === "pre_filter"
        ? this.bm25.search(q, opts.k, allowed)
        : this.bm25.search(q, opts.k).filter((h) => allowed(h.id));
    return hits.map((h) => {
      const doc = this.docs.get(h.id) as SyncedDoc;
      return { doc, tokens: estimateTokens(doc.title + doc.text) + 420 }; // page body beyond the summary
    });
  }
}
