import { describe, expect, it } from 'vitest';
import {
  byName,
  creatableProjects,
  DEFAULT_PRIORITY,
  defaultRepo,
  defaultTypeId,
} from './issue-defaults.ts';
import { PRIORITY_LABELS } from './format.ts';

describe('new issue defaults', () => {
  it('starts at medium priority', () => {
    expect(PRIORITY_LABELS[DEFAULT_PRIORITY]).toBe('Medium');
  });

  it("picks the project's Task type, whatever its case", () => {
    const types = [
      { id: 'typ_f', name: 'Feature' },
      { id: 'typ_t', name: 'task' },
    ];
    expect(defaultTypeId(types)).toBe('typ_t');
    expect(defaultTypeId([{ id: 'typ_b', name: 'Bug' }])).toBeNull();
  });

  it("prefers the project's default type while it is one of the project's types", () => {
    const types = [
      { id: 'typ_b', name: 'Bug' },
      { id: 'typ_t', name: 'Task' },
    ];
    expect(defaultTypeId(types, 'typ_b')).toBe('typ_b');
    expect(defaultTypeId(types, 'typ_gone')).toBe('typ_t');
    expect(defaultTypeId(types, null)).toBe('typ_t');
  });

  it("picks the project's first repository", () => {
    expect(defaultRepo([{ fullName: 'acme/app' }, { fullName: 'acme/api' }])).toBe('acme/app');
    expect(defaultRepo([])).toBeNull();
  });

  it('finds an item by name, whatever its case', () => {
    const types = [
      { id: 'typ_b', name: 'Bug' },
      { id: 'typ_t', name: 'Task' },
    ];
    expect(byName(types, 'bug')?.id).toBe('typ_b');
    expect(byName(types, 'Epic')).toBeUndefined();
    expect(byName(types, undefined)).toBeUndefined();
  });

  it('offers only active projects the caller can write to', () => {
    const projects = [
      { key: 'A', archivedAt: null, myAccess: 'write' as const },
      { key: 'B', archivedAt: null, myAccess: 'read' as const },
      { key: 'C', archivedAt: '2026-01-01T00:00:00.000Z', myAccess: 'manage' as const },
      { key: 'D', archivedAt: null, myAccess: 'manage' as const },
    ];
    expect(creatableProjects(projects).map((p) => p.key)).toEqual(['A', 'D']);
  });
});
