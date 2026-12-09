import type { DesignSummary, StudyResult } from "../../shared/types";
import { EmptyState } from "../../shared/ui/states";
import "./router.css";

const TIERS = ["small", "medium", "large"] as const;

export function RouterDrift({ study }: { study: StudyResult }) {
  const th: DesignSummary | undefined = study.designs.find((d) => d.name === "thompson");
  const rows = th?.tierShare.filter((t) => t.category === "analytics") ?? [];
  return (
    <section aria-labelledby="router">
      <h2 id="router">Model routing when a provider update degrades a tier</h2>
      <p className="lede">
        On day {study.driftDay} the {study.driftTier} model starts writing buggier analytics programs. The Thompson-sampling router only sees what
        production sees: failed checks, flags from the person, and a sampled judge. Each column is one day of analytics requests.
      </p>
      {rows.length === 0 ? (
        <EmptyState title="No router data for this split.">The Thompson design was not part of this run.</EmptyState>
      ) : (
        <figure className="drift">
          <div className="drift-chart" role="img" aria-label="Share of analytics requests sent to each model tier per day">
            {rows.map((r) => (
              <div key={r.day} className={`drift-day ${r.day === study.driftDay ? "is-drift" : ""}`} title={`day ${r.day}`}>
                {TIERS.map((t) => (
                  <span key={t} className={`tier-${t}`} style={{ height: `${r[t] * 100}%` }} />
                ))}
              </div>
            ))}
          </div>
          <figcaption>
            {TIERS.map((t) => (
              <span key={t} className="legend">
                <span className={`legend-chip tier-${t}`} />
                {t}
              </span>
            ))}
            <span className="legend">
              <span className="legend-chip drift-mark" />
              provider update
            </span>
          </figcaption>
        </figure>
      )}
    </section>
  );
}
