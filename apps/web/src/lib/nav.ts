import { goto, pushState, replaceState } from '$app/navigation';
import { resolve } from '$app/paths';
import { page } from '$app/state';

export { safeNext } from './safe-next.ts';

/**
 * App-internal links and navigation that work with both routers: normal path routing (the served app) and hash
 * routing (the self-contained demo, which may be hosted at any URL). Always build internal URLs through these.
 */
const HASH = import.meta.env.POIETIC_ISSUES_DEMO;

/** Link target for an app path such as `/p/ENG/board` or `/login?next=/p/ENG`. */
export function href(path: string): string {
  if (HASH) return `#${path}`;
  const q = path.indexOf('?');
  const pathname = q < 0 ? path : path.slice(0, q);
  return (resolve as (p: string) => string)(pathname) + (q < 0 ? '' : path.slice(q));
}

/** Navigates to an app path. */
export function navigate(path: string, options?: Parameters<typeof goto>[1]): Promise<void> {
  return goto(href(path), options);
}

/**
 * Rewrites the current entry's URL (a view's filters and display in its query) without moving focus or scroll, and
 * keeps the page state, so an open peek panel stays open (it lives in that state, not in the URL).
 */
export function replaceQuery(path: string): Promise<void> {
  return navigate(path, { replaceState: true, keepFocus: true, noScroll: true, state: page.state });
}

/** The current app path (without query) and its query parameters. */
export function current(): { path: string; params: URLSearchParams } {
  if (HASH) {
    const [path, query = ''] = page.url.hash.replace(/^#/, '').split('?');
    return { path: path || '/', params: new URLSearchParams(query) };
  }
  return { path: page.url.pathname, params: page.url.searchParams };
}

/** The sign-in page, set to come back to the current page (path and query) afterwards. */
export function signInPath(): string {
  const { path, params } = current();
  const query = params.toString();
  return `/login?next=${encodeURIComponent(query ? `${path}?${query}` : path)}`;
}

/** Absolute URL of an app path, for sharing. */
export function shareUrl(path: string): string {
  return new URL(href(path), location.href).href;
}

/** Shallow routing: a history entry with page state but the same app URL (e.g. the issue peek panel). */
export function pushPageState(state: App.PageState): void {
  pushState(HASH ? page.url.hash || '#/' : '', state);
}

/** Replaces the current history entry's page state, keeping the same app URL. */
export function replacePageState(state: App.PageState): void {
  replaceState(HASH ? page.url.hash || '#/' : '', state);
}

/**
 * Shows an issue in the peek panel. The panel gets one history entry however many issues it shows in turn, so
 * Back, or the panel's close button, closes it rather than stepping through the issues it showed.
 */
export function openPeek(key: string): void {
  if (page.state.peek) replacePageState({ ...page.state, peek: key });
  else pushPageState({ ...page.state, peek: key });
}

/** Closes the peek panel by leaving its history entry. */
export function closePeek(): void {
  if (page.state.peek) history.back();
}
