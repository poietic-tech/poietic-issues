import { describe, expect, it } from 'vitest';
import { invalidate } from './refresh.ts';

function fakeTab(visibilityState: DocumentVisibilityState) {
  const listeners = new Set<() => void>();
  return {
    visibilityState,
    addEventListener: (_: string, fn: () => void) => void listeners.add(fn),
    removeEventListener: (_: string, fn: () => void) => void listeners.delete(fn),
    show() {
      this.visibilityState = 'visible';
      for (const fn of [...listeners]) fn();
    },
    listeners,
  };
}

function fakeClient() {
  const calls: { method: string; filters: Record<string, unknown> }[] = [];
  return {
    calls,
    invalidateQueries: async (filters: Record<string, unknown> = {}) =>
      void calls.push({ method: 'invalidate', filters }),
    refetchQueries: async (filters: Record<string, unknown> = {}) =>
      void calls.push({ method: 'refetch', filters }),
  };
}

describe('invalidate', () => {
  it('refetches at once in a visible tab', async () => {
    const qc = fakeClient();
    await invalidate(qc as never, { queryKey: ['issues'] }, fakeTab('visible'));
    expect(qc.calls).toEqual([{ method: 'invalidate', filters: { queryKey: ['issues'] } }]);
  });

  it('only marks queries in a hidden tab, and refetches them once when it is shown', async () => {
    const qc = fakeClient();
    const tab = fakeTab('hidden');
    await invalidate(qc as never, {}, tab);
    await invalidate(qc as never, { queryKey: ['issue'] }, tab);
    expect(qc.calls).toEqual([
      { method: 'invalidate', filters: { refetchType: 'none' } },
      { method: 'invalidate', filters: { queryKey: ['issue'], refetchType: 'none' } },
    ]);
    expect(tab.listeners.size).toBe(1);

    tab.show();
    expect(qc.calls.slice(2)).toEqual([
      { method: 'refetch', filters: { type: 'active', predicate: expect.any(Function) } },
    ]);
    expect(tab.listeners.size).toBe(0);
    const predicate = qc.calls[2]!.filters.predicate as (q: unknown) => boolean;
    expect(predicate({ state: { isInvalidated: true } })).toBe(true);
    expect(predicate({ state: { isInvalidated: false } })).toBe(false);
  });

  it('refetches at once without a document', async () => {
    const qc = fakeClient();
    await invalidate(qc as never, {}, undefined);
    expect(qc.calls).toEqual([{ method: 'invalidate', filters: {} }]);
  });
});
