/**
 * Focus on open (ADR 0044, #103): a dialog or popover whose purpose is to type something (search to pick a value,
 * name a thing) opens with the caret in that field, so the first keystroke goes there.
 *
 * - Mark the primary field with `data-autofocus` (spread {@link PRIMARY}).
 * - Give every bits-ui `Dialog.Content`, `AlertDialog.Content` and `Popover.Content` an
 *   `onOpenAutoFocus={focusPrimary(() => ref)}` (`focus.test.ts` checks that each one does).
 *
 * Without a marked field, bits-ui's default applies (the first tabbable element). Closing is left to bits-ui: focus
 * returns to whatever was focused before the overlay opened (the trigger, or the page for keyboard shortcuts).
 */

/** The attribute that marks an overlay's primary field. */
export const AUTOFOCUS_ATTR = 'data-autofocus';

/** Spread onto the primary field: `<input {...PRIMARY} />`. */
export const PRIMARY = { [AUTOFOCUS_ATTR]: '' } as const;

/** What `focusPrimary` needs of the content element (an `HTMLElement` in the app). */
interface Container {
  querySelector(selector: string): { focus(options?: FocusOptions): void } | null;
}

/**
 * An `onOpenAutoFocus` handler: focuses the content's `[data-autofocus]` field instead of its first tabbable element
 * (often a close or back button, which is why the command menu opened from S/T/A/P/L lost the caret, #103).
 */
export function focusPrimary(content: () => Container | null | undefined) {
  return (event: Event) => {
    const field = content()?.querySelector(`[${AUTOFOCUS_ATTR}]`);
    if (!field) return;
    event.preventDefault();
    field.focus({ preventScroll: true });
  };
}

/**
 * Attachment for a field revealed inside an open overlay or panel (e.g. "Save as new view…"): focuses it when it
 * appears, as `focusPrimary` does for fields present when the overlay opens. `{@attach focusOnMount}`.
 */
export function focusOnMount(element: { focus(options?: FocusOptions): void }) {
  element.focus({ preventScroll: true });
}
