# 0041. Keys and value icons explain themselves on hover

- **Status:** Accepted
- **Date:** 2026-12-03

## Context

The web app shows project keys (`ENG`) and issue keys (`ENG-42`) in lists, board cards, breadcrumbs, sub-issues,
links, the activity timeline and the command menu. A key alone does not say which project it is, or what the
issue is about. Each place that wanted hover text wrote its own, or none.

## Decision

- **Hover text is the native `title` attribute.** No tooltip library: it needs no dependency, works on any element
  and is what the app already used.
- **Keys get their hover text from shared helpers.** `$lib/tooltips.ts` formats it (pure, unit-tested):
  a project key shows the project's name and description; an issue key shows its project's name and the issue's
  title. `$lib/project-directory.svelte.ts` holds the viewer's projects by key, filled by the app layout from the
  projects query, and exposes `projectTip(key)` and `issueTip(key, title?)`. Every place that renders a key uses
  them.

## Consequences

- A new place that shows a key calls `projectTip` or `issueTip`, rather than writing its own text.
- A project the viewer cannot see (or before the projects load) shows the bare key as its name.
- Native tooltips cannot be styled and appear after the browser's delay; a styled tooltip would replace the
  helpers' output target, not their text.
