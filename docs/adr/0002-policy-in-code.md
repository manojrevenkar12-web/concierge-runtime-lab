# ADR 0002: Action policy is enforced in code, not in the prompt

**Status:** accepted

## Context
Payroll changes must never be made by an agent; privileged applications need the manager's approval;
some actions (revoke all access, final pay) only make sense from an HR event. A prompt can say this,
and a model follows it most of the time.

## Decision
`configs/runtime.yml` gives each write a policy: `auto`, `by_app` (privileged apps go to approval),
`event_only` or `blocked`. Chat agents are not offered `event_only` or `blocked` tools at all, and
`decideAction` checks every write again before it runs. Approvals are created by the platform.

## Consequences
0 unapproved actions on dev against 119 for the chat assistant that had the same rules in its prompt.
