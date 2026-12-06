# 0042. The issue type is a primary field

- **Status:** Accepted
- **Date:** 2026-12-05

## Context

ADR 0036 gave issues a per-project type, but the web app treated it as a secondary field: lists left it out of
their default columns and, when added, showed only a colored dot; no key changed it; and the global view could not
group by it (#100). Every issue is filed as some kind of work, so the type belongs with status and priority.

## Decision

- **`T` sets the type**, like `S`, `A`, `P` and `L` (ADR 0016): on the focused, selected or open issue it opens the
  command menu in a "Set type" mode listing "No type" and the project's types, applied with `POST /issues/bulk`.
  The menu's root lists "Set type…", the selection bar has a Type action, and the shortcuts dialog lists the key.
  `t` was free in the layout's handler.
- **Lists and cards show the type by default.** The default list columns are key, title, status, **type**,
  priority, assignee, labels, updated; the default card fields are key, **type**, priority, assignee, labels
  (`DEFAULT_LIST_COLUMNS` and `DEFAULT_CARD_FIELDS` in the schema package).
- **View configs are version 2.** `migrateViewConfig` upgrades a version 1 config (or one without a version): if
  its columns, with no widths, are exactly the version 1 defaults, it gets the new defaults; the same for card
  fields. Anything the user changed is kept as it is. The version becomes 2 either way, so removing the type later
  sticks. The API still accepts `version: 1` in inputs; such a config is upgraded the same way when read.
- **A list cell names the type** (its colored dot and name) and is a type picker for writers, like status. Board
  cards stay compact: the dot alone, named on hover (ADR 0041); no type is a faint hollow dot. Grouped by type, the
  list hides the type column, as it does status when grouped by status.
- **The global view groups by type name.** Types belong to projects, so across projects it groups by name
  (case-insensitive): every project's "Bug" lands in one group, alphabetically after "No type".
- **Type is not sortable** (superseded by ADR 0043, which makes it sortable by name), like status and assignee: sorting is done by the server with keyset pagination over
  issue columns, and ordering by a type's position or name would need a join in both dialects for little gain over
  grouping by it.

## Consequences

- A new default column or card field needs another config version and a migration like this one, or existing
  views won't see it.
- A user who had exactly the old default columns sees the type column appear once; they can remove it.

## Alternatives considered

- **Add the type to every stored config.** Would override views whose columns a user had chosen.
- **Leave stored configs alone.** Every existing project's seeded views store the old defaults, so no one would
  see the new column unless they added it by hand.
