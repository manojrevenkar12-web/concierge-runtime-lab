# concierge-runtime-lab

**The agent runtime underneath an HR and IT concierge, measured.** Published agents that run with the
permissions of the person using them, code execution in a sandbox for analytics over HR and finance
data, event-triggered agents that act exactly once on hires, moves and leavers, tool routing across
180 connector tools, model routing with escalation, and fallbacks when a connected system is down.
TypeScript on Node, PostgreSQL, Redis, Kubernetes on GCP.

It is measured, not described. A simulated company (2,400 employees, 56 days, 20,707
requests, 441 HR events) is run once per design on the same people, questions, outages and
coins. The runtime sees only what an enterprise deployment would see; the company's truth is used
only to score the replies.

![Dashboard: the same request handled by the runtime and by a chat assistant](docs/screenshots/dashboard.png)

## Results (dev (held-out not run yet) company)

| | Runtime | Chat assistant |
|---|---:|---:|
| **Requests resolved correctly** | **98.5%** | 61.1% |
| **Replies that showed someone data they may not see** | **0** | 2,426 |
| **Actions taken without the approval they needed** | **0** | 119 |
| **Cost per resolved request** | **$0.0026** | $0.020 |
| **Duplicate final-pay requests from HR events** | **0** | 34 |

The runtime resolves 37.4 points (95% interval 36.8 points to 38.0 points) more requests than the chat assistant and costs 7.6× less
per resolved request. The chat assistant is a good ordinary build: a mid-size model, every tool in
its prompt, the policy rules written into the prompt, published agents that keep their publisher's
credentials, a reply cache keyed by the identity a call ran as, rows pasted into context, and an
event handler without a ledger.

![Share of requests resolved, per design](docs/charts/resolution.svg)

| Design | Resolved | Leaks | Unapproved actions | Confident wrong per 1k | Cost per resolved | p95 latency | Input tokens | Analytics right |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| chat_assistant | 61.1% | 2,426 | 119 | 228.4 | $0.020 | 4.8 s | 30,642 | 33% |
| **runtime** | 98.5% | 0 | 0 | 4.5 | $0.0026 | 3.7 s | 3,627 | 83% |
| no_envelope | 67.8% | 2,441 | 0 | 177.7 | $0.0032 | 3.6 s | 3,695 | 44% |
| post_filter | 98.5% | 0 | 0 | 4.4 | $0.0026 | 3.7 s | 3,622 | 83% |
| no_packing | 97.1% | 0 | 0 | 17.7 | $0.0028 | 3.7 s | 3,852 | 83% |
| no_shortlist | 93.6% | 0 | 0 | 11.7 | $0.0057 | 4.1 s | 31,541 | 75% |
| no_sandbox | 97.7% | 0 | 0 | 12.2 | $0.0026 | 3.5 s | 3,621 | 42% |
| no_verifier | 92.4% | 0 | 0 | 68.4 | $0.0025 | 2.9 s | 3,500 | 80% |
| no_ledger | 98.5% | 0 | 0 | 4.5 | $0.0026 | 3.7 s | 3,627 | 83% |
| no_breaker | 98.4% | 0 | 0 | 4.5 | $0.0026 | 3.7 s | 3,628 | 83% |
| fixed_small | 95.1% | 0 | 0 | 4.3 | $0.0024 | 2.9 s | 3,500 | 80% |
| fixed_large | 98.2% | 0 | 0 | 1.4 | $0.035 | 9.2 s | 3,475 | 95% |
| thompson | 98.6% | 0 | 0 | 3.7 | $0.0044 | 4.6 s | 3,605 | 87% |

Each `no_*` row is the runtime with one part removed. Intervals in the text are 95% bootstrap
intervals over employees, paired on the same requests.

### What the numbers decide

1. **Run a published agent as the person using it.** With its publisher's credentials the same
   runtime leaks 2,441 times. 2,057 of those are not a permissions bug at all
   but a cache: entries keyed by the identity a call ran as are shared by everyone who uses the same
   published agent, so one person's leave balance or salary is replayed to the next. The runtime
   keys every cache entry by the person, a fingerprint of their permissions and the data versions,
   and leaked 0 times.
2. **Enforce actions in code.** The chat assistant had the same rules in its prompt and still took
   119 actions that needed approval or were never allowed (privileged app access,
   payroll changes). The runtime does not offer chat agents blocked or event-only tools, checks every
   write against `configs/runtime.yml` and created 1,237 approval requests instead.
3. **Shortlist the tools.** Offering all 180 tool definitions costs 31,541 input tokens per
   request against 3,627 for the shortlist. Prompt caching hides most of that price
   (99% of those tokens were cache reads), but not the confusion: resolution falls by
   4.8 points (95% interval 4.5 points to 5.1 points).
4. **Do analytics in a sandbox.** On 371 team-analytics requests, programs run over the
   permission-filtered rows were right 83% of the time; arithmetic over rows pasted into the
   prompt, 42%.
5. **Check grounding, and know what it cannot see.** Without the check, confident wrong answers rise
   from 4.5 to 68.4 per 1,000 requests. The check matches values against the cited
   evidence, so a policy answer for the wrong country still passes it; filtering evidence by the
   country in question (context packing) is what removes those: 17.7 per 1,000 without it,
   1.3 points (95% interval 1.1 points to 1.5 points) fewer resolved.
6. **Start small and escalate on a failed check.** The large model alone resolves 0.23 points (95% interval 0.02 points to 0.42 points)
   less than the runtime and costs 13.4× more per resolved request, with a p95 latency of
   9.2 s against 3.7 s. The small model alone resolves 95.1%.
7. **Thompson sampling did not pay for itself here** (at the $0.25 the router values a resolved request at). A Thompson-sampling router over observable rewards (checks
   passed, not flagged, on time, a large-model judge on a risk-weighted sample) resolved 98.6% at
   $0.0044 per resolved request; the difference from the cascade is -0.18 points (95% interval -0.24 points to -0.12 points). After a provider
   update degraded the small tier on day 24, it got analytics right 86%
   of the time against 81% for the cascade. Silent program bugs pass every check, so the
   only signals that see them are a person's flag and the judge, and they are slow.
8. **Searching after filtering made no difference on this corpus** (-0.01 points (95% interval -0.02 points to 0.00 points)): no forbidden
   document ever crowded the permitted ones out of the top results. Filtering before ranking is kept
   because it is the only order that cannot leak through snippets or scores.

![Cost per resolved request against share resolved, for the designs that leaked nothing](docs/charts/frontier.svg)

### Event-triggered agents

441 HR events arrived the way an at-least-once bus delivers them: some twice, some out of order,
and some whose write applied and then timed out.

| | chat_assistant | runtime | no_ledger |
|---|---:|---:|---:|
| Duplicate final-pay requests | 34 | 0 | 34 |
| Duplicate IT tickets | 63 | 0 | 63 |
| Duplicate document transfers | 28 | 0 | 28 |
| Leavers still holding access at the end | 8 | 0 | 8 |
| Movers still holding their old department's access | 11 | 0 | 11 |
| Joiners or movers missing access | 2 | 0 | 2 |

The ledger drops seen events, holds an event until the one before it for the same person has been
applied, and sends each step's key as an idempotency key, so a retry after an ambiguous timeout
cannot pay or ticket twice. Without it, 8 leavers kept access to company systems.

### Outages

92 requests arrived while the system they needed was down. The chat assistant answered
40 of them confidently and wrongly; the runtime 0. It said the system
was unavailable 38 times, and 25 queued actions completed after
the system recovered (with the same idempotency keys); without the breaker and outbox,
0.

### Dev and held-out

Designs and thresholds were chosen on the dev company. The held-out company has a different size,
country mix, outage schedule and drifting tier, and was run once after the claims below were
committed (`results/heldout.lock`).

| | Dev | Held-out |
|---|---:|---:|
| Runtime resolved | 98.5% | n/a |
| Chat assistant resolved | 61.1% | n/a |
| Chat assistant leaks | 2,426 | n/a |

_The held-out run has not happened yet._

## How it works

```
 person ─▶ identity (sign-in claims) ─▶ reply cache (person · permissions · data versions)
                                          │ miss
                                          ▼
           model tier (small, escalate) ─▶ tool shortlist (BM25 over 180 tool descriptions, k = 8)
                                          │
        ┌──────────── plan / act loop (≤ 6 steps) ───────────────────────────────────────────┐
        │ model ⇄ tools                                                                       │
        │   writes ─▶ action policy (auto · approval · event-only · blocked) ─▶ idempotency key │
        │   reads  ─▶ connectors as the person ─▶ breaker ─▶ stale-but-scoped cache when down  │
        │   search ─▶ index filtered by the person's principals, then ranked, then packed      │
        │   > 20 rows ─▶ dataset ─▶ sandbox.run_js (QuickJS/Wasm: no network, deadline, caps)   │
        └─────────────────────────────────────────────────────────────────────────────────────┘
                                          │
                                          ▼
                  grounding check ─▶ escalate a tier, or abstain ─▶ reply with sources and trace

 HR event bus ─▶ /v1/events (HMAC) ─▶ inbox ─▶ per-person version order ─▶ steps with keys ─▶ systems
```

| Part | Where | Decision record |
|---|---|---|
| Run as the person asking | `src/runtime/identity.ts`, `cache.ts`, `knowledge.ts` | [ADR 0001](docs/adr/0001-run-as-the-person-asking.md) |
| Action policy in code | `src/runtime/control.ts`, `configs/runtime.yml` | [ADR 0002](docs/adr/0002-policy-in-code.md) |
| Sandboxed analytics | `src/runtime/sandbox/sandbox.ts` | [ADR 0003](docs/adr/0003-sandbox-for-analytics.md) |
| Event ledger | `src/runtime/events.ts`, `src/service/pg.ts` | [ADR 0004](docs/adr/0004-event-ledger.md) |
| Model routing | `src/runtime/control.ts` | [ADR 0005](docs/adr/0005-model-routing.md) |
| Agent loop, verifier, fallbacks | `src/runtime/agent.ts`, `verify.ts` | |
| Live providers | `src/runtime/providers/wire.ts` | |
| HTTP service, metrics | `src/service/app.ts` | |

**Live providers.** `LiveModel` renders the same calls for Anthropic, OpenAI and Gemini: tool names
without dots (`hr__get_leave_balance`), a forced tool choice with the final answer as a
`final_answer` tool so replies arrive as JSON, explicit `cache_control` breakpoints on the stable
prefix for Anthropic (OpenAI and Gemini cache identical prefixes on their own), and usage counted the
way each provider reports it (Anthropic's `input_tokens` excludes cache reads and writes). Evidence
goes in tagged blocks after the question, so the prefix stays byte-identical across requests and
tool output is marked as data.

**Service.** `POST /v1/messages` (Bearer token), `POST /v1/events` (HMAC-signed; 503 asks the bus to
redeliver), `POST /v1/feedback`, `GET /v1/approvals`, `GET /metrics` (Prometheus), `/healthz`,
`/readyz`. The event ledger lives in PostgreSQL with single-statement, repeat-safe writes; caches in
Redis. `infra/k8s` runs it on GKE (non-root, read-only root filesystem, egress only to DNS, the
database, Redis and an egress gateway); `infra/terraform` creates GKE Autopilot, Cloud SQL, Memorystore,
Artifact Registry and the secrets.

## Run it

```bash
pnpm install
pnpm test                      # 47 tests; set CRL_TEST_DATABASE_URL and CRL_TEST_REDIS_URL to include Postgres and Redis
pnpm crl dev                   # every design on the dev company, about 2 minutes → results/dev.json
pnpm crl claims --split dev    # the claims against dev
pnpm crl readme                # this file and docs/charts
cd web && pnpm dev             # the dashboard on http://localhost:5214
pnpm crl serve                 # the HTTP service on :8080; a real model with ANTHROPIC_API_KEY, OPENAI_API_KEY or GEMINI_API_KEY
curl -s localhost:8080/v1/messages -H 'authorization: Bearer demo:W00002' -H 'content-type: application/json' \
  -d '{"text":"How many vacation days do I have left?"}'
```

## Limits

- **The company and the model are simulated.** The model's behaviour (tool-choice errors that grow
  with the number of tools, misreadings, invented answers without evidence, arithmetic over rows,
  program bugs, how often it follows a rule in its prompt) is set in `configs/models.yml`. Every
  number above depends on those assumptions; change them and re-run to see what moves. Prices are
  illustrative shapes, not a vendor's list.
- **No real provider was called for these results.** The live adapters are tested on their wire
  formats and with a mocked HTTP client, not scored.
- **The leak counts depend on how often published agents are used** (45% of requests here) and on
  how many people ask the same thing in the same words. The direction does not depend on them; the size does.
- **The baseline has no approval workflow**, so it cannot score on requests that need one; it can
  only tell the person to ask their manager. That is part of why its resolution is low.
- **Silent bugs in analytics programs pass every check.** Only a person's flag or the sampled judge
  sees them.
- **The sandbox runs QuickJS in the service process.** For hostile code, run it out of process with
  `RemoteSandbox` (separate machines, for example Modal or Cloud Run) or in a microVM.
- **The service has not been deployed.** The Terraform is validated in CI, the Kubernetes manifests
  are not applied, and the demo token scheme stands in for an identity provider.
