# ADR 0005: Start on the small model and escalate on a failed check

**Status:** accepted (chosen on the dev company)

## Context
Three tiers with different price, latency and reliability. Options measured on dev: one fixed tier,
a cascade (small first, one tier up when the grounding check fails or the sandbox fails twice), and
Thompson sampling per request category over observable rewards (checks passed, not flagged by the
person, on time, a large-model judge on a risk-weighted sample), with forgetting so it follows drift.

## Decision
The runtime uses the cascade. Thompson sampling stays as a design (`thompson`) and in the code.

## Consequences
On dev the cascade resolved 98.5% at $0.0026 per resolved request; Thompson 98.6% at $0.0044 (its
judge calls and exploration cost more than the 0.18 points it bought, at the $0.25 the router
values a resolved request at); the large model alone 98.2% at
$0.035 with a p95 latency of 9.2 s. After the provider update degraded the small tier's programs, the
router took weeks to move most analytics traffic: the signals are weak because silent
bugs pass every check.
