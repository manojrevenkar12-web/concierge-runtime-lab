# ADR 0004: Event agents run through a ledger

**Status:** accepted

## Context
HR events reach agents through an at-least-once bus: some arrive twice, some out of order, and a
connector call can apply its write and still time out.

## Decision
An inbox drops seen event ids; a per-worker version number holds an event whose predecessor has not
been applied (for up to `event_hold_minutes`) and ignores older versions; each step has a key
`<event id>:<step>` that is recorded when the step succeeds and sent as the idempotency key, so a retry
after an ambiguous timeout cannot apply twice. Postgres implements the same store (`src/service/pg.ts`)
with single-statement, repeat-safe writes.

## Consequences
Dev: 0 duplicate final-pay requests, 0 leavers left with access, against 34 and 8 without the ledger.
