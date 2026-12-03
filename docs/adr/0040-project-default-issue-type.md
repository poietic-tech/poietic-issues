# 0040. A project can set a default issue type

- **Status:** Accepted
- **Date:** 2026-12-03

## Context

ADR 0036 gave issues an optional, per-project type with no default on create. The web app's create dialog filled in
a type anyway: the project's type named "Task", if it had one. Projects differ, though. A support project wants "Bug"
first, and an API client that leaves the type out should get the same answer as the dialog (#91).

## Decision

- **`projects.default_type_id`**, nullable, references `issue_types.id` with `on delete set null` (migration 0012).
  Every existing project starts with null. Projects expose it as `defaultTypeId`.
- **Set with `PATCH /projects/{project}` `{ defaultType }`**: one of the project's types by id or name
  (case-insensitive, like an issue's `type`), or null for none. A type of another project, or an unknown name, is a 404. Editors may set it, as they manage the types themselves. A change is recorded in `project.updated` as
  `defaultTypeId: { from, to }`. The CLI has `project edit --default-type <type|none>`.
- **Or at creation, with `POST /projects` `{ defaultType }`**: a name among the types every project starts with
  (`DEFAULT_ISSUE_TYPES`: Feature, Bug, Task; case-insensitive), or null or omitted for none. An id can't name a
  type that does not exist yet, so it is a 404, like an unknown name; nothing is created. `project.created` carries
  the default (its type's id is chosen before the types are inserted), so no `project.updated` follows. The CLI has
  `project create --default-type <type>`, and the web app's create-project dialog offers the starting types
  (`DEFAULT_ISSUE_TYPES` lives in the schema package so the dialog can import it).
- **Creating an issue without `type`** gives it the project's default type. An explicit `type: null` still means no
  type. With no default, nothing changes: the API leaves the type empty.
- **Deleting the default type** moves the default along with the issues: to `moveIssuesTo` when given, otherwise
  to none. The service does this itself (and records `project.updated`); the foreign key's `set null` is a backstop.
- **Agents see it in `GET /projects/{project}/schema/issue`** (`project schema` in the CLI): `x-default-type` is
  the type's name or null, and when set it is the `default` of `create.properties.type`. `update` has none, since
  leaving `type` out of an update keeps the issue's type.
- **The web create dialog** starts with the project's default type. With none, it keeps its old guess, the type named
  "Task", so projects that never set a default see no change. The default is chosen in the Issue types section of the
  project settings.

## Consequences

- With no default set, the dialog's "Task" guess and the API's "no type" still differ, as before. Setting a default
  makes them agree.
- A project's default type can't be a type of another project, so moving an issue between projects never carries a
  default across.

## Alternatives considered

- **Backfill every project's default to its Task type.** The API and the dialog would agree from the start, but API
  and CLI clients that relied on "no type" when leaving it out would start getting Task without asking.
- **An `is_default` flag on `issue_types`.** Needs a "one per project" rule that both dialects enforce. A column on
  the project gives that for free.
