import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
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

/** Every `.svelte` file under `src`. */
function svelteFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return svelteFiles(path);
    return entry.name.endsWith('.svelte') ? [path] : [];
  });
}

/** A field that takes typing: a text-like input, a textarea, a command search or a markdown editor. */
const TEXT_FIELD =
  /<input\b(?![^>]*type="(?:checkbox|radio|button|submit|file|color|range|hidden)")|<textarea\b|<Command\.Input\b|<MarkdownEditor\b/;

describe('overlays with a text field focus their primary field on open (ADR 0044)', () => {
  const src = fileURLToPath(new URL('..', import.meta.url));
  // Each bits-ui overlay content: its opening tag (skipping the `>` of arrow functions) and its body.
  const overlays = svelteFiles(src).flatMap((file) =>
    [
      ...readFileSync(file, 'utf8').matchAll(
        /<((?:Dialog|AlertDialog|Popover)\.Content)\b((?:=>|[^>])*)>([\s\S]*?)<\/\1>/g,
      ),
    ].map((m) => ({ file: relative(src, file), tag: m[2]!, body: m[3]! })),
  );
  const withFields = overlays.filter((o) => TEXT_FIELD.test(o.body));

  it('finds the overlays', () => {
    expect(overlays.length).toBeGreaterThan(5);
    expect(withFields.length).toBeGreaterThan(3);
  });

  it.each(withFields.map((o) => [o.file, o.tag] as const))(
    '%s passes onOpenAutoFocus={focusPrimary(…)}',
    (_file, tag) => {
      expect(tag).toMatch(/onOpenAutoFocus=\{focusPrimary\(/);
    },
  );
});
