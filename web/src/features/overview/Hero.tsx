import { motion, useReducedMotion } from "motion/react";
import { int, pct, usd } from "../../shared/format";
import type { StudyResult } from "../../shared/types";
import "./hero.css";

export function Hero({ study }: { study: StudyResult }) {
  const reduce = useReducedMotion();
  const rt = study.designs.find((d) => d.name === "runtime");
  const ca = study.designs.find((d) => d.name === "chat_assistant");
  if (!rt || !ca) return null;
  const lines = [
    <>
      {int(rt.requests)} requests from {int(study.employees)} employees over {study.days} days.
    </>,
    <>
      The runtime resolved <em className="pine">{pct(rt.resolution)}</em> and showed nobody data they may not see.
    </>,
    <>
      The chat assistant resolved <em className="iris">{pct(ca.resolution)}</em> and leaked <em className="leak">{int(ca.leaks)}</em> times.
    </>,
    <>
      Each resolved request cost {usd(rt.costPerResolved)} against {usd(ca.costPerResolved)}.
    </>,
  ];
  return (
    <header className="hero">
      <p className="hero-kicker">concierge-runtime-lab · {study.split === "heldout" ? "held-out company, run once" : "dev company"}</p>
      <h1 className="hero-statement">
        {lines.map((l, i) => (
          <motion.span
            // biome-ignore lint/suspicious/noArrayIndexKey: fixed sentence order
            key={i}
            className="hero-line"
            initial={reduce ? false : { opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.45, delay: reduce ? 0 : 0.08 * i, ease: [0.2, 0, 0, 1] }}
          >
            {l}{" "}
          </motion.span>
        ))}
      </h1>
    </header>
  );
}
