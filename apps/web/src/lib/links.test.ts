import { describe, expect, it } from 'vitest';
import { isPlainClick } from './links.ts';

const click = {
  button: 0,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  defaultPrevented: false,
};

describe('isPlainClick', () => {
  it('handles a primary click (or Enter on the link) in the app', () => {
    expect(isPlainClick(click)).toBe(true);
  });

  it('leaves modified and non-primary clicks to the browser', () => {
    for (const key of ['metaKey', 'ctrlKey', 'shiftKey', 'altKey'] as const)
      expect(isPlainClick({ ...click, [key]: true })).toBe(false);
    expect(isPlainClick({ ...click, button: 1 })).toBe(false);
  });

  it('ignores a click something else already handled', () => {
    expect(isPlainClick({ ...click, defaultPrevented: true })).toBe(false);
  });
});
