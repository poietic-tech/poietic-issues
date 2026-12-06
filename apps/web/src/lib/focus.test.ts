import { describe, expect, it, vi } from 'vitest';
import { AUTOFOCUS_ATTR, PRIMARY, focusOnMount, focusPrimary } from './focus.ts';

describe('focusPrimary', () => {
  it('focuses the marked field and stops the default (first tabbable) focus', () => {
    const field = { focus: vi.fn() };
    const querySelector = vi.fn(() => field);
    const event = new Event('open', { cancelable: true });
    focusPrimary(() => ({ querySelector }))(event);
    expect(querySelector).toHaveBeenCalledWith(`[${AUTOFOCUS_ATTR}]`);
    expect(field.focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(event.defaultPrevented).toBe(true);
  });

  it('leaves the default when there is no marked field or no content yet', () => {
    const none = new Event('open', { cancelable: true });
    focusPrimary(() => ({ querySelector: () => null }))(none);
    expect(none.defaultPrevented).toBe(false);
    const missing = new Event('open', { cancelable: true });
    focusPrimary(() => null)(missing);
    expect(missing.defaultPrevented).toBe(false);
  });

  it('PRIMARY spreads the marker attribute', () => {
    expect(PRIMARY).toEqual({ [AUTOFOCUS_ATTR]: '' });
  });

  it('focusOnMount focuses the element', () => {
    const field = { focus: vi.fn() };
    focusOnMount(field);
    expect(field.focus).toHaveBeenCalledWith({ preventScroll: true });
  });
});
