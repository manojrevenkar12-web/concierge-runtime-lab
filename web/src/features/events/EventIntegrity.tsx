import { int } from "../../shared/format";
import type { DesignSummary, EventScore } from "../../shared/types";
import "./events.css";

const ROWS: { key: keyof EventScore; label: string }[] = [
  { key: "duplicateFinalPay", label: "Duplicate final-pay requests" },
  { key: "duplicateTickets", label: "Duplicate IT tickets" },
  { key: "duplicateTransfers", label: "Duplicate document transfers" },
  { key: "orphanedAccess", label: "Leavers still holding access" },
  { key: "staleAccess", label: "Movers holding old access" },
  { key: "missingAccess", label: "Joiners or movers missing access" },
];

export function EventIntegrity({ designs }: { designs: DesignSummary[] }) {
  const cols = ["chat_assistant", "no_ledger", "runtime"].map((n) => designs.find((d) => d.name === n)).filter((d): d is DesignSummary => !!d);
  const events = cols[0]?.events.events ?? 0;
  return (
    <section aria-labelledby="events">
      <h2 id="events">Event-triggered agents: hires, moves and leavers</h2>
      <p className="lede">
        {int(events)} HR events, delivered at least once and sometimes out of order; some writes applied and then timed out. Counts are what
        was left wrong in payroll, the identity provider and the service desk at the end.
      </p>
      <div className="event-grid" style={{ gridTemplateColumns: `minmax(14rem, 1fr) repeat(${cols.length}, minmax(6rem, 8rem))` }}>
        <span />
        {cols.map((c) => (
          <span key={c.name} className="event-head">
            {c.name}
          </span>
        ))}
        {ROWS.map((r) => (
          <div key={r.key} className="event-row" role="row">
            <span>{r.label}</span>
            {cols.map((c) => {
              const v = c.events[r.key];
              return (
                <span key={c.name} className={`num event-cell ${v > 0 ? "bad" : "ok"}`}>
                  {int(v)}
                </span>
              );
            })}
          </div>
        ))}
      </div>
    </section>
  );
}
