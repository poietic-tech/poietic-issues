import { describe, expect, it } from 'vitest';
import { fieldTooltip, issueKeyTooltip, keySegments, projectTooltip } from './tooltips.ts';

const eng = { name: 'Engineering', description: 'Product engineering work.' };

describe('projectTooltip', () => {
  it('shows the name, then the description', () => {
    expect(projectTooltip('ENG', eng)).toBe('Engineering\nProduct engineering work.');
  });
  it('shows just the name without a description', () => {
    expect(projectTooltip('ENG', { name: 'Engineering', description: '  ' })).toBe('Engineering');
  });
  it('clips a long description', () => {
    const tip = projectTooltip('ENG', { name: 'E', description: 'x'.repeat(1000) });
    expect(tip.length).toBeLessThan(300);
    expect(tip.endsWith('…')).toBe(true);
  });
  it('falls back to the key for an unknown project', () => {
    expect(projectTooltip('ENG', undefined)).toBe('ENG');
  });
});

describe('issueKeyTooltip', () => {
  it('shows the project name, then the issue title', () => {
    expect(issueKeyTooltip('ENG-4', 'Fix login', eng)).toBe('Engineering\nFix login');
  });
  it('shows the project key when the project is unknown', () => {
    expect(issueKeyTooltip('ENG-4', 'Fix login', undefined)).toBe('ENG\nFix login');
  });
  it('shows just the project without a title', () => {
    expect(issueKeyTooltip('ENG-4', undefined, eng)).toBe('Engineering');
  });
});

describe('fieldTooltip', () => {
  it('names the field and its value', () => {
    expect(fieldTooltip('Priority', 'High')).toBe('Priority: High');
  });
});

describe('keySegments', () => {
  it('splits out the given keys only', () => {
    expect(keySegments('linked: ENG-1 blocks OPS-22', ['ENG-1', 'OPS-22'])).toEqual([
      { text: 'linked: ' },
      { text: 'ENG-1', key: 'ENG-1' },
      { text: ' blocks ' },
      { text: 'OPS-22', key: 'OPS-22' },
    ]);
    expect(keySegments('renamed to “ENG-9 rework”', [])).toEqual([
      { text: 'renamed to “ENG-9 rework”' },
    ]);
  });
});
