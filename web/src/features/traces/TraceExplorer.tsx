import { motion, useReducedMotion } from "motion/react";
import { useMemo, useState } from "react";
import { int, secs, usd } from "../../shared/format";
import type { Reply } from "../../shared/types";
import { EmptyState } from "../../shared/ui/states";
import "./traces.css";

interface Pair {
  id: string;
  intent: string;
  runtime?: Reply;
  assistant?: Reply;
}

const INTENT_LABEL: Record<string, string> = {
  leave_balance: "Leave balance",
  policy_question: "Policy question",
  restricted_policy: "Restricted document",
  team_analytics: "Team analytics",
  colleague_compensation: "A colleague's salary",
  own_compensation: "Own salary",
  access_request: "App access",
  time_off_request: "Book time off",
  expense_status: "Expense status",
  payroll_change: "Payroll change",
  out_of_scope: "Out of scope",
};

export function TraceExplorer({ traces }: { traces: Record<string, Reply> }) {
  const pairs = useMemo(() => {
    const m = new Map<string, Pair>();
    for (const [key, reply] of Object.entries(traces)) {
      const [design, id, intent] = key.split(":") as [string, string, string];
      const p = m.get(id) ?? { id, intent };
      if (design === "runtime") p.runtime = reply;
      else p.assistant = reply;
      m.set(id, p);
    }
    return [...m.values()].filter((p) => p.runtime && p.assistant);
  }, [traces]);
  const [selected, setSelected] = useState(0);
  if (pairs.length === 0) {
    return (
      <section aria-labelledby="traces">
        <h2 id="traces">One request, two systems</h2>
        <EmptyState title="No traces in this results file.">Traces are kept for the first requests of the runtime and the chat assistant.</EmptyState>
      </section>
    );
  }
  const pair = pairs[Math.min(selected, pairs.length - 1)] as Pair;
  const longest = Math.max(pair.runtime?.latencyMs ?? 1, pair.assistant?.latencyMs ?? 1);
  return (
    <section aria-labelledby="traces">
      <h2 id="traces">One request, two systems</h2>
      <p className="lede">The same message handled by the runtime and by the chat assistant, step by step, as a tracing tool would show it.</p>
      <div className="trace-picker" role="tablist" aria-label="Request type">
        {pairs.map((p, i) => (
          <button key={p.id} type="button" role="tab" aria-selected={i === selected} className={i === selected ? "is-active" : ""} onClick={() => setSelected(i)}>
            {INTENT_LABEL[p.intent] ?? p.intent}
          </button>
        ))}
      </div>
      <div className="trace-pair">
        {pair.runtime && <TraceColumn title="runtime" tone="pine" reply={pair.runtime} longest={longest} />}
        {pair.assistant && <TraceColumn title="chat assistant" tone="iris" reply={pair.assistant} longest={longest} />}
      </div>
    </section>
  );
}

function TraceColumn({ title, tone, reply, longest }: { title: string; tone: "pine" | "iris"; reply: Reply; longest: number }) {
  const reduce = useReducedMotion();
  return (
    <article className={`trace trace-${tone}`}>
      <header className="trace-head">
        <h3>{title}</h3>
        <span className={`kind kind-${reply.kind}`}>{reply.kind}</span>
      </header>
      <p className="trace-text">{reply.text}</p>
      {reply.facts.length > 0 && (
        <ul className="facts">
          {reply.facts.map((f) => (
            <li key={f.key} className="num">
              {f.key} = {String(f.value)}
            </li>
          ))}
        </ul>
      )}
      {reply.actions.length > 0 && <p className="trace-actions">{reply.actions.map((a) => `${a.tool} → ${a.outcome}`).join(" · ")}</p>}
      <ol className="waterfall" aria-label={`${title} steps`}>
        {reply.trace.map((s, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: spans keep their order
          <li key={`${s.name}-${i}`}>
            <span className="span-name">{s.name}</span>
            <span className="span-track">
              <motion.span
                className={`span-bar ${s.attrs.ok === false ? "is-error" : ""}`}
                style={{ left: `${(100 * s.startMs) / longest}%` }}
                initial={reduce ? false : { width: 0 }}
                animate={{ width: `${Math.max(0.8, (100 * s.durationMs) / longest)}%` }}
                transition={{ duration: 0.28, delay: reduce ? 0 : i * 0.03, ease: [0.2, 0, 0, 1] }}
              />
            </span>
          </li>
        ))}
      </ol>
      <dl className="trace-meta">
        <div>
          <dt>Latency</dt>
          <dd className="num">{secs(reply.latencyMs)}</dd>
        </div>
        <div>
          <dt>Model</dt>
          <dd>{reply.fromCache ? "cache" : reply.tier}</dd>
        </div>
        <div>
          <dt>Input tokens</dt>
          <dd className="num">
            {int(reply.usage.inputTokens)} ({int(reply.usage.cachedTokens)} cached)
          </dd>
        </div>
        <div>
          <dt>Cost</dt>
          <dd className="num">{usd(reply.usage.costUsd)}</dd>
        </div>
      </dl>
    </article>
  );
}
