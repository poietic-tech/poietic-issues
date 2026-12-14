import { describe, expect, it } from 'vitest';
import { describeError, jsonLogger } from './log.ts';

function capture() {
  const lines: Array<{ level: string; record: Record<string, unknown> }> = [];
  const log = jsonLogger((line, level) => lines.push({ level, record: JSON.parse(line) }));
  return { log, lines };
}

describe('jsonLogger', () => {
  it('writes the platform line shape, with the event as msg and as event', () => {
    const { log, lines } = capture();
    log.info('tracker.created', { key: 'PDT-1', repo: 'poietic-tech/x', number: 3 });
    expect(lines).toHaveLength(1);
    const { level, record } = lines[0]!;
    expect(level).toBe('info');
    expect(record).toMatchObject({
      service: 'github-sync',
      level: 'info',
      msg: 'tracker.created',
      event: 'tracker.created',
      key: 'PDT-1',
      repo: 'poietic-tech/x',
      number: 3,
    });
    expect(record.ts).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  });

  it('passes the level to the writer, so warnings and errors can go to stderr', () => {
    const { log, lines } = capture();
    log.warn('tracker.retry', { attempt: 2 });
    log.error('fatal', { error: describeError(new Error('boom')) });
    expect(lines.map((l) => l.level)).toEqual(['warn', 'error']);
    expect(lines[1]!.record.error).toBe('Error: boom');
  });

  it('redacts credential-like field names', () => {
    const { log, lines } = capture();
    log.info('started', { as: 'claude', token: 'pat_secret' });
    expect(lines[0]!.record.token).toBe('[redacted]');
    expect(lines[0]!.record.as).toBe('claude');
  });
});
