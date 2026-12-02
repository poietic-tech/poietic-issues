# 0038. An unknown handle refreshes the directory once

- **Status:** Accepted
- **Date:** 2026-12-02

## Context

Handles are the issuer's (ADR 0031), and local users are a cache of its directory (ADR 0027). The cache is refreshed
when a person signs in and when a signed-in client lists users, at most every five minutes. Looking someone up by
handle does neither. So after a rename on auth.poietic.tech, the new handle answered "not found" until someone happened
to list users or the renamed person signed in. That broke `issue edit --assignee <new handle>`, `assignee=` filters and
`GET /users/<new handle>`, while the web app (which lists users first) seemed fine.

Refreshing inside the lookup is not an option: most lookups run in a write transaction, the refresh takes its own
write lock, and on SQLite that would deadlock.

## Decision

- **Errors say which handle was unknown.** `DomainError.unknownHandle` is set where a user reference that is a handle
  (not `me`, not an id) matches nobody: `getUserRow` (`NOT_FOUND`), the `assignee` and `creator` filters, and
  user-type custom fields (`VALIDATION_FAILED`). The response is unchanged.
- **The server retries the handler once.** With a directory configured, every API route's handler is wrapped. When it
  throws such an error for a signed-in request, the directory is refreshed and the handler runs again with the same
  validated input. By then the first attempt's transaction has rolled back. The retry stays inside the request's
  idempotency claim, so an `Idempotency-Key` stores only the final answer.
- **Bounded.** `refreshForUnknownHandle` ignores the five-minute TTL but reads the directory at most every 30 seconds,
  and shares a read already in flight. It retries only after a successful read. A handle that is still unknown
  answers as before, after at most one extra directory read. Anonymous requests never refresh.

## Consequences

- A handle renamed on the issuer works in the tracker on the first request that names it.
- A request with an unknown handle can take one directory read longer (five-second timeout).
- A handler that commits a transaction and then fails on an unknown handle in a second one would run its first
  transaction again. No handler does that today: each resolves users inside the one transaction it writes in.
