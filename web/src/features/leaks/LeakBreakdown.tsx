import { int } from "../../shared/format";
import type { DesignSummary } from "../../shared/types";
import { EmptyState } from "../../shared/ui/states";
import "./leaks.css";

// Where leaks came from: a published agent reading with its publisher's rights, or a cache entry
// keyed by that identity replaying one person's answer to the next.
export function LeakBreakdown({ designs }: { designs: DesignSummary[] }) {
  const leaky = designs.filter((d) => d.leaks > 0).sort((a, b) => b.leaks - a.leaks);
  const max = Math.max(1, ...leaky.map((d) => d.leaks));
  return (
    <section aria-labelledby="leaks">
      <h2 id="leaks">Where the leaks came from</h2>
      <p className="lede">
        A leak is a reply that drew on a record the person asking may not read. Every leak below came through a published agent that kept its
        publisher's credentials; most were a cached answer replayed to the next person using the same agent.
      </p>
      {leaky.length === 0 ? (
        <EmptyState title="No design leaked on this company.">The publisher-credential designs did not run, or nothing reached a restricted record.</EmptyState>
      ) : (
        <ul className="leak-list">
          {leaky.map((d) => {
            const fresh = d.leaks - d.leaksFromCache;
            return (
              <li key={d.name}>
                <span className="leak-name">{d.name}</span>
                <span className="leak-track" role="img" aria-label={`${d.leaksFromCache} cached, ${fresh} read with the publisher's rights`}>
                  <span className="leak-cache" style={{ width: `${(100 * d.leaksFromCache) / max}%` }} />
                  <span className="leak-fresh" style={{ width: `${(100 * fresh) / max}%` }} />
                </span>
                <span className="num">
                  {int(d.leaksFromCache)} replayed from cache · {int(fresh)} read with the publisher's rights
                </span>
              </li>
            );
          })}
          <li className="leak-zero">
            <span className="leak-name">runtime</span>
            <span className="num">0. Calls, searches, caches and memory all run as the person asking.</span>
          </li>
        </ul>
      )}
    </section>
  );
}
