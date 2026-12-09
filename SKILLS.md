# SKILLS.md

Repeatable tasks in this repository.

## Add a connector tool
1. Add its `ToolSpec` to `CORE_TOOLS` in `src/connectors/catalog.ts` (name, description, params,
   `kind`, `supportsIdempotencyKey` for writes).
2. Give it a policy in `configs/runtime.yml` under `actions:` if it writes.
3. Implement it in `src/world/backend.ts` with the access rule it enforces.
4. Run `pnpm test`; the shortlist test data in `scratch/` is not needed.

## Add a design or an ablation
1. Add it under `designs:` in `configs/runtime.yml`, using `base: runtime` and the flags it changes.
2. `pnpm crl dev`, then `pnpm crl readme`. The scoreboard and the README pick it up.

## Change the model behaviour assumptions
Edit `configs/models.yml`. Every behaviour number there is an assumption of the simulated model; the
README says so. Re-run `pnpm crl dev` and look at what moves before changing claims.

## Run against a real provider
Set `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` or `GEMINI_API_KEY` and `pnpm crl serve`. The service uses
`LiveModel` (`src/runtime/providers/wire.ts`) with the model ids in `configs/models.yml` (`live:`).

## Release the held-out run (once)
1. Write the claims in `configs/claims.yml` from the dev results. Commit and push.
2. `pnpm crl heldout` (refuses if `results/heldout.lock` exists), `pnpm crl claims`, `pnpm crl readme`.
3. Record what happened in `docs/HELDOUT_LOG.md`. Never rewrite the first run.
