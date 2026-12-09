# ADR 0001: A published agent runs as the person using it

**Status:** accepted

## Context
Sana lets employees publish agents that colleagues subscribe to. The simplest build keeps the
credentials the agent was built with: the publisher's. Every subscriber then reads with the
publisher's rights, and anything keyed by "the identity this ran as" (reply caches, tool caches,
memory) is shared between them.

## Decision
Every run resolves one principal, the authenticated caller. Connector calls pass it as `actAs`;
search filters by its principals before ranking; reply cache keys carry the person, a permission
fingerprint and the data versions; memory is keyed by person; sandbox datasets are what the
caller's calls returned. The caller's profile from their sign-in claims is put in context so the
agent does not need a privileged lookup to know who is asking.

## Consequences
Leaks on the dev company: 0, against 2,441 for the same runtime with the publisher's credentials
(`no_envelope`); 84% of those were cached answers replayed to the next subscriber. Cache hit rate
drops because entries are per person; that is the price.
