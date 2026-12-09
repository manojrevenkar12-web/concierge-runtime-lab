import { useState } from "react";
import { EventIntegrity } from "./features/events/EventIntegrity";
import { LeakBreakdown } from "./features/leaks/LeakBreakdown";
import { Hero } from "./features/overview/Hero";
import { RouterDrift } from "./features/router/RouterDrift";
import { Scoreboard } from "./features/scoreboard/Scoreboard";
import { TraceExplorer } from "./features/traces/TraceExplorer";
import { useStudy } from "./shared/useStudy";
import { EmptyState, ErrorState, Skeleton } from "./shared/ui/states";
import "./app.css";

export function App() {
  const [split, setSplit] = useState<"heldout" | "dev">("heldout");
  const load = useStudy(split);
  return (
    <main className="page">
      <nav className="split-switch" aria-label="Which company">
        {(["heldout", "dev"] as const).map((s) => (
          <button key={s} type="button" aria-pressed={split === s} onClick={() => setSplit(s)}>
            {s === "heldout" ? "Held-out company" : "Dev company"}
          </button>
        ))}
      </nav>
      {load.state === "loading" && <Skeleton rows={6} label="Loading results" />}
      {load.state === "error" && <ErrorState message={load.message} onRetry={load.retry} />}
      {load.state === "empty" && (
        <EmptyState title={split === "heldout" ? "The held-out company has not been run yet." : "No dev results yet."}>
          {split === "heldout" ? "It runs once, after the claims are committed: npm run crl heldout." : "Run pnpm crl dev to produce them."}
        </EmptyState>
      )}
      {load.state === "ready" && (
        <>
          <Hero study={load.data} />
          <Scoreboard designs={load.data.designs} />
          <LeakBreakdown designs={load.data.designs} />
          <TraceExplorer traces={load.data.traces} />
          <EventIntegrity designs={load.data.designs} />
          <RouterDrift study={load.data} />
        </>
      )}
      <footer className="foot muted">Simulated company; numbers from results/{split}.json. See the README for what is simulated.</footer>
    </main>
  );
}
