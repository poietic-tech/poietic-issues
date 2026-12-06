# 0043. Issues sort by status, type and assignee

- **Status:** Accepted
- **Date:** 2026-12-05

## Context

Lists could not be sorted by status, type or assignee (ADR 0036, ADR 0042, #100). The issue row holds only the
reference's id, and the order people mean (workflow order, a type's name, a person's name) lives in another table.
The server sorts with keyset pagination over one SQL expression per sort field, and the web app re-sorts cached
lists on live updates with `compareIssues`, so both need a key that gives exactly the same order (ADR 0010). Lists
can also span projects (`GET /issues`, `POST /issues/search` without a project, the global view), where one
project's positions mean nothing next to another's.

## Decision

- **One rule per field, the same in a project and across projects:**
  - **status:** by workflow category in `STATUS_CATEGORIES` order (backlog, unstarted, started, completed,
    canceled), then by the status's position in its project's workflow. Within a project that is the workflow order
    whenever categories are kept in order, and across projects "all started work" stays together. The key is the
    number `category index × 1,000,000 + position`. A status always exists, so there is no null.
  - **type:** by name, ASCII-lowercased and compared byte-wise, like `title`; no type sorts last ascending. Not by
    position: positions are per project, and "position then name" would interleave unrelated types across projects.
    The name is what the global view groups by (ADR 0042) and needs no new data on the issue.
  - **assignee:** by display name, ASCII-lowercased and compared byte-wise, then by handle; unassigned sorts last
    ascending.
  - Descending reverses each key, so the missing values come first, as with `dueDate`. Ties fall through to the next
    sort spec and finally the issue id.
- **Text keys carry their null order in a prefix.** A present type or assignee sorts as `'0' + lowered name` (for
  the assignee, then `\u0001` and the handle, so "Ann" sorts before "Ann B"); a missing one is `'1'`. A prefix,
  unlike a high sentinel character, sorts the same in JavaScript's UTF-16 comparison and in the databases' byte
  order.
- **SQL.** `sortExpression` builds the status key from the `statuses as s` join every listing already has (a
  `case` over the categories), and the type and assignee keys as correlated scalar subqueries
  (`coalesce((select '0' || lower(name) … where id = i.type_id), '1')`). Text keys get `collate "C"` on Postgres,
  through the same helper as `title`. Every expression is one value, so the keyset condition and the base64 cursor
  work unchanged. There is no other dialect difference.
- **Issues carry `status.position`.** `StatusSummary` gains `position` (additive), so `sortKey` stays a pure
  function of the issue. Type and assignee names were already embedded.
- **The web makes the Status, Type and Assignee headers sortable** in project lists, like Priority. The global view
  has a fixed sort (most recently updated first) and no sortable headers, so it is unchanged.

## Consequences

- Reordering a project's statuses changes the server's order at once, but issues already cached in the web app
  keep their old `status.position` until refetched; a live re-sort can place one issue by the stale position until
  then. Renaming a type or a user has the same effect.
- Like `title`, names are lowered ASCII-only on the client; Postgres's `lower()` also lowers non-ASCII letters, so
  names that differ only in a non-ASCII letter's case can order differently on Postgres than in a live re-sort.
- A project with 1,000,000 statuses would break the status key; positions are dense from 0, so this is theoretical.
- Sorting by a reference costs a subquery per row; listings are paged (200 at most), and the lookups are by primary
  key.
