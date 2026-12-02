import { describe, expect, it } from 'vitest';
import { DEFAULT_PRIORITY, defaultRepo, defaultTypeId } from './issue-defaults.ts';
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

  it("picks the project's first repository", () => {
    expect(defaultRepo([{ fullName: 'acme/app' }, { fullName: 'acme/api' }])).toBe('acme/app');
    expect(defaultRepo([])).toBeNull();
  });
});
