import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clampColumnWidth,
  COLUMN_MAX,
  COLUMN_MIN,
  columnSortDir,
  isSortableColumn,
  loadColumnWidths,
  nextColumnSort,
  saveColumnWidths,
} from './columns.ts';

function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (k) => data.get(k) ?? null,
    key: (i) => [...data.keys()][i] ?? null,
    removeItem: (k) => void data.delete(k),
    setItem: (k, v) => void data.set(k, String(v)),
  };
}

afterEach(() => vi.unstubAllGlobals());

describe('column sorting', () => {
  it('sorts only by fields the server can sort by', () => {
    expect(isSortableColumn('priority')).toBe(true);
    expect(isSortableColumn('dueDate')).toBe(true);
    expect(isSortableColumn('key')).toBe(true);
    expect(isSortableColumn('status')).toBe(true);
    expect(isSortableColumn('type')).toBe(true);
    expect(isSortableColumn('assignee')).toBe(true);
    expect(isSortableColumn('labels')).toBe(false);
    expect(isSortableColumn('cf:points')).toBe(false);
    expect(isSortableColumn('rank')).toBe(false);
  });

  it('reports the direction only for the leading sort field', () => {
    const sort = [
      { field: 'priority', dir: 'desc' as const },
      { field: 'createdAt', dir: 'asc' as const },
    ];
    expect(columnSortDir(sort, 'priority')).toBe('desc');
    expect(columnSortDir(sort, 'createdAt')).toBeNull();
    expect(columnSortDir([], 'priority')).toBeNull();
  });

  it('sorts ascending first, then flips direction', () => {
    const asc = nextColumnSort([{ field: 'updatedAt', dir: 'desc' }], 'priority');
    expect(asc).toEqual([{ field: 'priority', dir: 'asc' }]);
    const desc = nextColumnSort(asc, 'priority');
    expect(desc).toEqual([{ field: 'priority', dir: 'desc' }]);
    expect(nextColumnSort(desc, 'priority')).toEqual([{ field: 'priority', dir: 'asc' }]);
  });
});

describe('column widths', () => {
  it('clamps to the minimum and maximum', () => {
    expect(clampColumnWidth(4)).toBe(COLUMN_MIN);
    expect(clampColumnWidth(5000)).toBe(COLUMN_MAX);
    expect(clampColumnWidth(120.6)).toBe(121);
    expect(clampColumnWidth(Number.NaN)).toBeUndefined();
  });

  it('saves and loads widths, and none clears them', () => {
    const storage = memoryStorage();
    vi.stubGlobal('localStorage', storage);
    expect(loadColumnWidths()).toEqual({});
    saveColumnWidths({ status: 180, 'cf:points': 64 });
    expect(loadColumnWidths()).toEqual({ status: 180, 'cf:points': 64 });
    saveColumnWidths({});
    expect(storage.length).toBe(0);
  });

  it('ignores junk and unavailable storage', () => {
    const storage = memoryStorage();
    vi.stubGlobal('localStorage', storage);
    storage.setItem('poietic-issues.column-widths', 'not json');
    expect(loadColumnWidths()).toEqual({});
    storage.setItem('poietic-issues.column-widths', '[1,2]');
    expect(loadColumnWidths()).toEqual({});
    storage.setItem('poietic-issues.column-widths', '{"status":"wide","labels":2,"key":90}');
    expect(loadColumnWidths()).toEqual({ labels: COLUMN_MIN, key: 90 });
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
      removeItem: () => {
        throw new Error('blocked');
      },
    });
    expect(loadColumnWidths()).toEqual({});
    expect(() => saveColumnWidths({ status: 100 })).not.toThrow();
  });
});
