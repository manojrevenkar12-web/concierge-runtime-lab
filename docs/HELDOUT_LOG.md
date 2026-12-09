# Held-out log

The held-out company runs once. This file records what happened, in order, and is never rewritten.

## Pre-registration

- Designs, thresholds and the default router (cascade) were chosen on the dev company.
- 24 claims were written in `configs/claims.yml` from `results/dev.json` (all 24 hold on dev) and
  committed and pushed before the held-out run.

## Held-out run (2026-12-09)

- Run once on the held-out company (seed 301, 3,100 employees, 56 days, 18,173 requests), from
  pre-registration commit `a710449`. Lock: `results/heldout.lock`, results digest `17e21038a7b56b1d`.
- 24 of 24 pre-registered claims hold (`results/claims-heldout.json`).
- Runtime: 98.5% resolved, 0 records shown to someone who may not read them, 0 unapproved actions,
  $0.0026 per resolved request.
- Chat assistant: 62.4% resolved, 1,953 leaks, $0.0204 per resolved request.
- Large model alone: 98.3% resolved at $0.0353 per resolved request. Thompson router: 98.6% at $0.0048.
- No design, threshold or claim was changed after the run.
