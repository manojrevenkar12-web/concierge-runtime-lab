import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import { Scoreboard } from "./features/scoreboard/Scoreboard";
import type { DesignSummary, StudyResult } from "./shared/types";

const design = (name: string, resolution: number, leaks: number): DesignSummary => ({
  name, label: name, requests: 1000, resolution, leaks, leaksPer1k: leaks, leaksFromCache: Math.floor(leaks / 2), leaksViaPublished: leaks,
  unapproved: 0, confidentWrongPer1k: 1, costPerResolved: 0.003, p95LatencyMs: 3000, meanInputTokens: 4000, analyticsAccuracy: 0.8, tierShare: [],
  events: { duplicateFinalPay: 0, duplicateTickets: 0, duplicateTransfers: 0, orphanedAccess: 0, staleAccess: 0, missingAccess: 0, events: 10 },
});
const study: StudyResult = { split: "heldout", employees: 100, days: 10, driftDay: 5, driftTier: "small", designs: [design("runtime", 0.98, 0), design("chat_assistant", 0.6, 40)], comparisons: [], traces: {} };

afterEach(() => vi.restoreAllMocks());

describe("dashboard", () => {
  it("shows a loading state, then the results", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(study)));
    render(<App />);
    expect(screen.getByRole("status", { name: "Loading results" })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText(/leaked/)).toBeInTheDocument());
    expect(screen.getByRole("heading", { name: "Every design on the same requests" })).toBeInTheDocument();
  });

  it("explains an unrun held-out split instead of failing", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("", { status: 404 }));
    render(<App />);
    await waitFor(() => expect(screen.getByText("The held-out company has not been run yet.")).toBeInTheDocument());
  });

  it("offers a retry when the file cannot be read", async () => {
    const f = vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("network down")).mockResolvedValue(new Response(JSON.stringify(study)));
    render(<App />);
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("network down"));
    fireEvent.click(screen.getByRole("button", { name: "Load again" }));
    await waitFor(() => expect(screen.getByText(/leaked/)).toBeInTheDocument());
    expect(f).toHaveBeenCalledTimes(2);
  });

  it("sorts the scoreboard", () => {
    render(<Scoreboard designs={study.designs} />);
    fireEvent.click(screen.getByRole("button", { name: "Leaks" }));
    const rows = screen.getAllByRole("row").slice(1);
    expect(rows[0]).toHaveTextContent("runtime");
  });
});
