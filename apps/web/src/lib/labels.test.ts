import { describe, expect, it } from 'vitest';
import { findLabelByName, pickLabelColor } from './labels.ts';
import { PALETTE } from './palette.ts';

describe('findLabelByName', () => {
  const labels = [
    { id: '1', name: 'Bug' },
    { id: '2', name: 'Needs design' },
  ];

  it('matches trimmed and case-insensitively', () => {
    expect(findLabelByName(labels, '  bug ')?.id).toBe('1');
    expect(findLabelByName(labels, 'NEEDS DESIGN')?.id).toBe('2');
  });

  it('finds nothing for a new or blank name', () => {
    expect(findLabelByName(labels, 'bugs')).toBeUndefined();
    expect(findLabelByName(labels, '   ')).toBeUndefined();
  });
});

describe('pickLabelColor', () => {
  it('picks a palette colour, the same one for the same name', () => {
    const color = pickLabelColor('frontend', []);
    expect(PALETTE).toContain(color);
    expect(pickLabelColor(' Frontend ', [])).toBe(color);
  });

  it('skips the greys and the near-black', () => {
    for (const name of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'])
      expect(['#6b7280', '#78716c', '#0f172a']).not.toContain(pickLabelColor(name, []));
  });

  it('prefers a colour no label uses yet', () => {
    const used = PALETTE.filter((c) => c !== '#22c55e').map((color) => ({ color }));
    expect(pickLabelColor('anything', used)).toBe('#22c55e');
  });

  it('falls back to any colour when all are taken', () => {
    const used = PALETTE.map((color) => ({ color: color.toUpperCase() }));
    expect(PALETTE).toContain(pickLabelColor('anything', used));
  });
});
