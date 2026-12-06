import { describe, expect, it } from 'vitest';
import { FieldRegistry } from './fields.ts';
import { evaluateCondition, normalizeFilter } from './filter.ts';
import {
  DEFAULT_CARD_FIELDS,
  DEFAULT_LIST_COLUMNS,
  defaultViewConfig,
  migrateViewConfig,
} from './view-config.ts';

describe('normalizeFilter', () => {
  it('coerces values to field types', () => {
    const { filter, errors } = normalizeFilter({
      conditions: [
        { field: 'priority', op: 'in', value: ['1', '2'] },
        { field: 'assignee', op: 'isNull', value: 'true' as unknown as boolean },
        { field: 'estimate', op: 'gte', value: '2.5' },
      ],
    });
    expect(errors).toEqual([]);
    expect(filter.conditions.map((c) => c.value)).toEqual([[1, 2], true, 2.5]);
  });

  it('reports unknown fields, unsupported operators and bad values', () => {
    const { errors } = normalizeFilter({
      conditions: [
        { field: 'nope', op: 'eq', value: 1 },
        { field: 'priority', op: 'contains', value: 'x' },
        { field: 'status', op: 'in', value: 'x' },
        { field: 'status', op: 'eq', value: null },
      ],
    });
    expect(errors).toHaveLength(4);
  });

  it('knows custom fields registered for a project', () => {
    const registry = new FieldRegistry([{ key: 'severity', name: 'Severity', type: 'select' }]);
    expect(
      normalizeFilter({ conditions: [{ field: 'cf:severity', op: 'eq', value: 'high' }] }, registry)
        .errors,
    ).toEqual([]);
  });
});

describe('evaluateCondition', () => {
  it('treats null like SQL three-valued logic resolved to "not equal"', () => {
    expect(evaluateCondition(null, 'neq', 'a')).toBe(true);
    expect(evaluateCondition(null, 'eq', 'a')).toBe(false);
    expect(evaluateCondition(null, 'in', ['a', null])).toBe(true);
    expect(evaluateCondition(null, 'nin', ['a'])).toBe(true);
    expect(evaluateCondition(null, 'gt', 1)).toBe(false);
  });

  it('uses "has" semantics for set fields', () => {
    expect(evaluateCondition(['x', 'y'], 'eq', 'x')).toBe(true);
    expect(evaluateCondition(['x'], 'nin', ['y', 'z'])).toBe(true);
    expect(evaluateCondition([], 'isNull', true)).toBe(true);
  });
});

describe('view config', () => {
  it('fills defaults and migrates partial stored configs', () => {
    expect(defaultViewConfig('board').board.cardFields).toEqual([
      'key',
      'type',
      'priority',
      'assignee',
      'labels',
    ]);
    expect(defaultViewConfig('list').sort).toEqual([{ field: 'updatedAt', dir: 'desc' }]);
    const migrated = migrateViewConfig({ board: { cardFields: ['key'] } });
    expect(migrated.board.cardFields).toEqual(['key']);
    expect(migrated.list.columns.length).toBeGreaterThan(0);
  });

  it('shows the type by default, next to status and priority', () => {
    const config = defaultViewConfig('list');
    expect(config.version).toBe(2);
    expect(config.list.columns.map((c) => c.field)).toEqual([
      'key',
      'title',
      'status',
      'type',
      'priority',
      'assignee',
      'labels',
      'updatedAt',
    ]);
  });

  it('adds the type to version 1 configs still on the old defaults, and to nothing else', () => {
    const legacy = ['key', 'title', 'status', 'priority', 'assignee', 'labels', 'updatedAt'];
    const v1 = {
      version: 1,
      list: { columns: legacy.map((field) => ({ field })), groupBy: 'status' },
      board: { groupBy: 'status', cardFields: ['key', 'priority', 'assignee', 'labels'] },
    };
    const migrated = migrateViewConfig(v1);
    expect(migrated.version).toBe(2);
    expect(migrated.list.columns.map((c) => c.field)).toEqual(DEFAULT_LIST_COLUMNS);
    expect(migrated.board.cardFields).toEqual(DEFAULT_CARD_FIELDS);
    expect(migrated.list.groupBy).toBe('status');

    // Customized: trimmed or resized columns keep the user's choice.
    const custom = migrateViewConfig({
      version: 1,
      list: { columns: [{ field: 'key' }, { field: 'title', width: 200 }] },
      board: { cardFields: ['key', 'assignee'] },
    });
    expect(custom.list.columns).toEqual([{ field: 'key' }, { field: 'title', width: 200 }]);
    expect(custom.board.cardFields).toEqual(['key', 'assignee']);
    const resized = migrateViewConfig({
      ...v1,
      list: { columns: legacy.map((field) => ({ field, width: 100 })) },
    });
    expect(resized.list.columns.map((c) => c.field)).toEqual(legacy);

    // Version 2: removing the type sticks, even if that leaves the old defaults.
    const removed = migrateViewConfig({ ...v1, version: 2 });
    expect(removed.list.columns.map((c) => c.field)).toEqual(legacy);
    expect(migrateViewConfig(removed)).toEqual(removed);
  });
});
