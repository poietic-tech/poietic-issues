# 0044. Overlays focus their primary field on open

- **Status:** Accepted
- **Date:** 2026-12-06

## Context

Pressing S, T, A, P or L opens the command menu in an edit mode (ADR 0016), but the caret was not in its search
field: typing did nothing until Tab (#103). bits-ui's dialogs and popovers focus their **first tabbable element**
on open, and in an edit mode that is the menu's Back button, which sits before the search field. Other overlays
worked only by accident of their markup (a picker's search field happens to come first) or by ad hoc code (an
`autofocus` attribute in one dialog, an effect calling `focus()` in another).

## Decision

- **An overlay whose purpose is to type (search to pick a value, name a thing) opens with the caret in that
  field.** It does not depend on the field's position in the markup.
- **One mechanism, in `$lib/focus.ts`.** The primary field carries `data-autofocus` (spread `PRIMARY`), and the
  overlay's bits-ui `Dialog.Content`, `AlertDialog.Content` or `Popover.Content` passes
  `onOpenAutoFocus={focusPrimary(() => ref)}`. `focusPrimary` focuses the marked field and cancels bits-ui's default;
  with no marked field the default (first tabbable element) applies. No `autofocus` attributes or focusing effects.
- **Enforced by a test.** `focus.test.ts` reads every `.svelte` file and fails when an overlay content containing a
  text field (text input, textarea, `Command.Input`, `MarkdownEditor`) does not pass `focusPrimary`, so a new
  overlay gets the behaviour, or an explicit decision that it has no primary field (the colour picker, whose swatches
  come first; the views menu).
- **A field revealed inside something already open** (Link issue, Save as new view…) focuses itself with
  `{@attach focusOnMount}`.
- **The command menu keeps the caret in its search field when its mode changes**, by mouse as well as keyboard:
  choosing an action or clicking Back refocuses it.
- **Closing is bits-ui's default:** focus returns to what was focused before the overlay opened, such as a picker's
  trigger. Shortcuts are pressed with the page focused, so focus stays on the page and j/k, Escape and the other
  shortcuts keep working.

## Consequences

- Every picker (status, type, assignee, priority, labels, project), the command menu in every mode, and the new
  issue and new project dialogs open ready to type. E2E tests type with `page.keyboard`, not `fill`, so they
  catch a field that is not focused.
- The static check is a text match on component source; an overlay built some other way (a new primitive, or the
  content's tag split across components) is not covered and needs the same handling by hand.
- Settings pages edit inline, with fields always visible, so they need nothing; a settings dialog with a single
  field added later falls under the test.
