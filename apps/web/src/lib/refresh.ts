import type { InvalidateQueryFilters, QueryClient } from '@tanstack/svelte-query';

/** The part of `document` this uses (a fake tab in tests). */
type Visibility = {
  readonly visibilityState: DocumentVisibilityState;
  addEventListener(type: 'visibilitychange', listener: () => void): void;
  removeEventListener(type: 'visibilitychange', listener: () => void): void;
};
type Client = Pick<QueryClient, 'invalidateQueries' | 'refetchQueries'>;

/** Clients with a refetch waiting for their tab to be shown. */
const waiting = new WeakSet<Client>();

/**
 * Marks queries out of date, as `invalidateQueries` does, but refetches them only in a tab someone is looking at.
 * Live events and sign-in changes reach every open tab at the same moment, so refetching at once in each would send
 * one full page load per tab in the same second (a dozen tabs tripped the zone's per-IP rate limit). A hidden tab
 * marks the queries and refetches the ones still on screen when it is next shown.
 */
export function invalidate(
  qc: Client,
  filters: InvalidateQueryFilters = {},
  doc: Visibility | undefined = globalThis.document,
): Promise<void> {
  if (!doc || doc.visibilityState === 'visible') return qc.invalidateQueries(filters);
  if (!waiting.has(qc)) {
    waiting.add(qc);
    const shown = () => {
      if (doc.visibilityState !== 'visible') return;
      doc.removeEventListener('visibilitychange', shown);
      waiting.delete(qc);
      void qc.refetchQueries({ type: 'active', predicate: (q) => q.state.isInvalidated });
    };
    doc.addEventListener('visibilitychange', shown);
  }
  return qc.invalidateQueries({ ...filters, refetchType: 'none' });
}
