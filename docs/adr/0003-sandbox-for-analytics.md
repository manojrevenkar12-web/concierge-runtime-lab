# ADR 0003: Analytics run as programs in a sandbox, not as arithmetic in the prompt

**Status:** accepted

## Context
Managers ask for averages and totals over their reporting line: hundreds or thousands of rows.
Pasted into context, the rows cost tokens and the model's arithmetic gets worse with every row.

## Decision
Tool results with more than 20 rows become a dataset. The model sees the columns and five sample rows
and writes a program; `sandbox.run_js` runs it in QuickJS compiled to WebAssembly: no network, no
filesystem, no host objects, a deadline, a memory cap, numeric results only. Record ids are stripped
before the program sees the rows. A `RemoteSandbox` adapter runs the same contract over HTTP (for
example on Modal or Cloud Run) when programs should not share the service's machine.

## Consequences
Analytics answered correctly: 83% against 42% with rows in context (dev). Silent program bugs
(a forgotten status filter) still pass every check; the sampled judge is the only signal that sees them.
