import { useMemo, useState } from "react";
import { designColour, int, pct, secs, usd } from "../../shared/format";
import type { DesignSummary } from "../../shared/types";
import "./scoreboard.css";

type Key = "resolution" | "leaks" | "unapproved" | "confidentWrongPer1k" | "costPerResolved" | "p95LatencyMs" | "meanInputTokens";
const COLUMNS: { key: Key; label: string; format: (v: number) => string; better: "high" | "low" }[] = [
  { key: "resolution", label: "Resolved", format: (v) => pct(v), better: "high" },
  { key: "leaks", label: "Leaks", format: int, better: "low" },
  { key: "unapproved", label: "Unapproved actions", format: int, better: "low" },
  { key: "confidentWrongPer1k", label: "Wrong per 1k", format: (v) => v.toFixed(1), better: "low" },
  { key: "costPerResolved", label: "Cost per resolved", format: usd, better: "low" },
  { key: "p95LatencyMs", label: "p95 latency", format: secs, better: "low" },
  { key: "meanInputTokens", label: "Input tokens", format: int, better: "low" },
];

export function Scoreboard({ designs }: { designs: DesignSummary[] }) {
  const [sort, setSort] = useState<Key>("resolution");
  const rows = useMemo(() => {
    const col = COLUMNS.find((c) => c.key === sort)!;
    return [...designs].sort((a, b) => (col.better === "high" ? b[sort] - a[sort] : a[sort] - b[sort]));
  }, [designs, sort]);
  return (
    <section aria-labelledby="scoreboard">
      <h2 id="scoreboard">Every design on the same requests</h2>
      <p className="lede">Each row is the runtime with one part removed, or a different model policy. Sort by any column.</p>
      <div className="table-wrap">
        <table className="scoreboard">
          <thead>
            <tr>
              <th scope="col">Design</th>
              {COLUMNS.map((c) => (
                <th key={c.key} scope="col" aria-sort={sort === c.key ? "descending" : "none"}>
                  <button type="button" className={sort === c.key ? "is-sorted" : ""} onClick={() => setSort(c.key)}>
                    {c.label}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((d) => (
              <tr key={d.name} className={d.name === "runtime" ? "is-runtime" : ""}>
                <th scope="row">
                  <span className="swatch" style={{ background: designColour(d.name) }} />
                  <span className="design-name">{d.name}</span>
                  <span className="design-label">{d.label}</span>
                </th>
                {COLUMNS.map((c) => (
                  <td key={c.key} className={`num ${c.key === "leaks" && d.leaks > 0 ? "bad" : ""} ${c.key === "unapproved" && d.unapproved > 0 ? "bad" : ""}`}>
                    {c.key === "resolution" ? (
                      <span className="bar-cell">
                        <span className="bar" style={{ width: `${Math.round(d.resolution * 90)}px`, background: designColour(d.name) }} />
                        {c.format(d[c.key])}
                      </span>
                    ) : (
                      c.format(d[c.key])
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
