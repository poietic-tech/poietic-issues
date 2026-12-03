# 0039. A global view lists issues across projects

- **Status:** Accepted
- **Date:** 2026-12-02

## Context

The web app showed one project at a time, so there was no way to see, for example, every open issue someone can
read. The API could already search across projects with `POST /issues/search`. But signed-out visitors may only send
`GET` requests (ADR 0021), and they can browse public projects. Statuses, labels, issue types and custom fields
belong to a project (ADR 0036), so a list spanning projects cannot offer one project's pickers for them.

## Decision

- **`GET /issues` lists issues across every readable project.** It takes the same query parameters as
  `GET /projects/{project}/issues` and calls the same `listIssues` service without a project. Signed-out visitors
  get public projects only. Names in filters resolve in any readable project, as `POST /issues/search` already did.
- **The web app has a global view at `/issues`**, with an "All issues" sidebar entry. Its state is in the URL query
  (`state`, `q`, `assignee`, `priority`, `project`, `not`, `group`), so a view can be shared. It shows open issues
  (status category backlog, unstarted or started) by default, and offers Closed and All.
- **It filters and groups only by what every project shares**: text, status category, assignee and priority go to
  the server. The project filter is applied to the result, since the project is not a filter field. Groups are
  project (by key, the default), priority, assignee or none.
- **Rows are read-only.** The list reuses `IssueList` with a read-only stand-in for project data. An issue opens in
  the peek panel, which loads the issue's own project and edits with that project's access.
- **Cross-project lists are cached under `['issues', '*', query]`.** `*` is never a project key. Live events and edits
  update an issue's lists through `issueListsOf(project)`, which matches that project's lists and the global ones.

## Consequences

- Saved views stay per project. The global view has no saved views; a shared URL takes their place for now.
- Adding a `project` filter field would let the server filter by project and the global view use its filter
  language fully. Until then, the project filter is applied in the browser, to at most the 5000 issues a list loads.
