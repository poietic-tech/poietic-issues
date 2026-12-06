/** What `isPlainClick` reads of a click (a `MouseEvent` in the app). */
interface Click {
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  defaultPrevented: boolean;
}

/**
 * Whether a click on an app link should be handled in the app (peek panel, closing a dialog) rather than left to the
 * browser: a primary-button click, or Enter on the focused link, without a modifier. Cmd/Ctrl/Shift/middle clicks
 * keep their browser meaning (new tab or window), so the link's `href` must still be a real app URL.
 */
export function isPlainClick(event: Click): boolean {
  return (
    !event.defaultPrevented &&
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  );
}
