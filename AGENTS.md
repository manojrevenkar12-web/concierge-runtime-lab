# AGENTS.md

How to work in this repository, for people and for coding agents (Claude Code reads this through
CLAUDE.md; Codex and Cursor read it directly).

## What this is

A TypeScript agent runtime for an enterprise HR and IT concierge, and a lab that measures it against
a simulated company whose truth the runtime never sees. `src/runtime` is the product. `src/world` is
the company, its systems and a simulated model. `src/lab` runs designs and scores them.

## Fast feedback

```bash
pnpm install
pnpm typecheck && pnpm lint && pnpm test          # about 15 s; Postgres/Redis tests need CRL_TEST_DATABASE_URL / CRL_TEST_REDIS_URL
pnpm crl dev --limit 3000                          # a quick study on part of the dev company
cd web && pnpm test && pnpm build
```

## Invariants (do not break these)

1. **The runtime never imports `src/world`.** It sees connectors, a directory, a model client and a
   clock through `src/runtime/types.ts`. A test enforces this.
2. **A run acts as the person asking.** Connector calls, search, caches, memory and sandbox datasets
   carry that person's identity. A published agent never runs with its publisher's rights in the
   runtime design; `no_envelope` exists only as an ablation.
3. **Code decides what may happen; the model proposes.** Action policy is in `configs/runtime.yml`
   (`actions:`) and enforced in `src/runtime/control.ts`. Blocked and event-only tools are not
   offered to chat agents at all.
4. **Every write carries an idempotency key** when the design has a ledger, and event steps are
   recorded before they are skipped on retry.
5. **Online signals only.** The router learns from what production can see (checks, flags, the
   sampled judge), never from the world's truth.
6. **Settings live in config.** Thresholds, prices, rates and designs are in `configs/`. No magic
   numbers in code paths that decide outcomes.
7. **Generated files are generated.** `README.md`, `docs/charts/*`, `results/*.json` and
   `web/public/data/*` come from `pnpm crl ...`. Edit `docs/README.template.md` instead.
8. **The held-out company runs once.** `results/heldout.lock` exists after the first run and the
   command refuses to run again. Claims in `configs/claims.yml` are committed before it.

## Conventions

- TypeScript strict, ESM, Biome for format and lint, Vitest.
- Money is never a float in a connector write; rates and prices in config are per million tokens.
- Small modules with one job; comments say why, not what.
- The dashboard (`web/`) is feature-first (`src/features/*`), tokens in `src/shared/theme.css`, and
  every view has loading, error and empty states.
