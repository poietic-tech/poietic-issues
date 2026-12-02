import { SORTABLE_FIELDS, type SortSpec } from '@poietic-tech/issues-schema';

/**
 * List column headers: sorting by a column (through the view's `sort`, which the server applies) and each
 * column's width, dragged by its header's right edge and remembered per browser (a convenience, never shared).
 */

const SORTABLE = new Set<string>(SORTABLE_FIELDS);

/** Whether the server can sort by this column. */
export function isSortableColumn(field: string): boolean {
  return SORTABLE.has(field) && field !== 'rank';
}

/** The direction the list is sorted by this column, or null when another field leads. */
export function columnSortDir(sort: readonly SortSpec[], field: string): 'asc' | 'desc' | null {
  const first = sort[0];
  return first?.field === field ? first.dir : null;
}

/** The sort after clicking a column's header: ascending first, then flipping direction on each click. */
export function nextColumnSort(sort: readonly SortSpec[], field: string): SortSpec[] {
  return [{ field, dir: columnSortDir(sort, field) === 'asc' ? 'desc' : 'asc' }];
}

/** The narrowest a column can be dragged, in pixels. */
export const COLUMN_MIN = 32;
/** The widest a column can be dragged, in pixels. */
export const COLUMN_MAX = 640;
/** Arrow-key step on a column's resize handle. */
export const COLUMN_STEP = 16;

const KEY = 'poietic-issues.column-widths';

/** A width clamped to `[COLUMN_MIN, COLUMN_MAX]`, rounded to whole pixels; undefined for junk. */
export function clampColumnWidth(width: number): number | undefined {
  if (!Number.isFinite(width)) return undefined;
  return Math.round(Math.min(Math.max(width, COLUMN_MIN), COLUMN_MAX));
}

/** The saved widths by field; empty when none are saved or storage is unavailable. */
export function loadColumnWidths(): Record<string, number> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const widths: Record<string, number> = {};
    for (const [field, value] of Object.entries(parsed)) {
      const width = typeof value === 'number' ? clampColumnWidth(value) : undefined;
      if (width !== undefined) widths[field] = width;
    }
    return widths;
  } catch {
    return {};
  }
}

/** Saves the widths; none at all clears the saved value. */
export function saveColumnWidths(widths: Record<string, number>): void {
  try {
    if (Object.keys(widths).length === 0) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, JSON.stringify(widths));
  } catch {
    // storage unavailable: the widths apply for this page only
  }
}
