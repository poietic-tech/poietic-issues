# 0045. A created issue opens, and is linked until you move on

- **Status:** Accepted
- **Date:** 2026-12-06

## Context

After creating an issue in the web app there was no clear way to get to it (#106). The success toast said
"Created KEY" with an "Open" button that always went to the issue page, even from a list with a peek panel. With
"Create more" on, the toast sat behind the modal dialog, so the keyboard could not reach it, and clicking it moved
the page underneath while the dialog stayed open. With "Create more" off, the dialog closed and left you where you
were.

## Decision

- **"Create more" off: the new issue opens as the current view opens issues** (`openIssue` in `$lib/ui.svelte.ts`,
  shared with Enter/o and the command menu): in the peek panel on a project list or board and on All issues, else on
  its page (`/i/KEY`). Focus is left to bits-ui's close handling (ADR 0044), which puts it back on the page, so
  issue shortcuts act on the opened issue at once.
- **A sub-issue is the exception:** creating one from an issue's Sub-issues section keeps the parent open (page or
  peek panel), where the new sub-issue now appears in the list. Jumping away from the issue being broken down would
  be the surprise.
- **"Create more" on: the dialog's footer links the last issue created** ("Created KEY title") until the next one.
  The link sits inside the dialog, so it is in the focus trap and reachable with Tab; the caret goes back to the
  title for the next issue.
- **Every create shows a success toast that links the issue** by key and title (8 seconds).
- **Links to created issues are real anchors** (`href()` from `$lib/nav.ts`), so Cmd/Ctrl/middle click opens a new
  tab as usual. A plain click or Enter (`isPlainClick` in `$lib/links.ts`) closes the dialog if it is open and opens
  the issue as above. Toasts take an `action` with an `href` to render a link instead of a button.

## Consequences

- E2E tests read a new issue's key from its toast link (`createdKey` in `e2e/fixtures.ts`), not from toast text.
- Opening a created issue from the link discards whatever is typed in the dialog for the next issue; the link is
  "go there now", and a modified click keeps the dialog.
- A view that wants created issues opened differently sets `ui.opener`, as it already does for Enter/o.
