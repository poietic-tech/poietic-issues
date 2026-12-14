import { createTestContext, type TestContext } from '@poietic-tech/issues-core/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app.ts';
import { createLogger, errFields, silentLogger } from './logger.ts';

/** A logger whose JSON lines are collected, parsed, in `lines`. */
function collecting(level = 'debug') {
  const lines: Record<string, unknown>[] = [];
  const logger = createLogger({
    level,
    sink: (_level, line) => void lines.push(JSON.parse(line) as Record<string, unknown>),
  });
  return { lines, logger };
}

describe('createLogger', () => {
  it('writes the shared line shape for the issues service', () => {
    const { lines, logger } = collecting('info');
    logger.info('tracker listening', { port: 3000 });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      service: 'issues',
      level: 'info',
      msg: 'tracker listening',
      port: 3000,
    });
    expect(typeof lines[0]!.ts).toBe('string');
  });

  it('maps pino-style levels: trace keeps debug lines, fatal keeps only errors', () => {
    const trace = collecting('trace');
    trace.logger.debug('d');
    expect(trace.lines.map((l) => l.msg)).toEqual(['d']);
    const fatal = collecting('fatal');
    fatal.logger.warn('w');
    fatal.logger.error('e');
    expect(fatal.lines.map((l) => l.msg)).toEqual(['e']);
  });

  it('drops everything when silent', () => {
    const lines: string[] = [];
    const logger = createLogger({ level: 'silent', sink: (_level, line) => void lines.push(line) });
    logger.error('nothing');
    silentLogger.error('nothing either');
    expect(lines).toEqual([]);
  });
});

describe('errFields', () => {
  it('keeps the name, message and stack an operator needs', () => {
    const fields = errFields(new TypeError('bad input'));
    expect(fields).toMatchObject({ error_name: 'TypeError', error_message: 'bad input' });
    expect(String(fields.error_stack)).toContain('TypeError: bad input');
  });
});

describe('the request line', () => {
  let t: TestContext;
  beforeAll(async () => {
    t = await createTestContext();
  });
  afterAll(async () => {
    await t.destroy();
  });

  it("carries the request id and continues the caller's trace", async () => {
    const { lines, logger } = collecting('info');
    const app = createApp({ db: t.db, logger });
    const res = await app.request('http://t/api/v1/projects', {
      headers: {
        'x-request-id': 'req-log-1',
        traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
      },
    });
    expect(res.status).toBeLessThan(500);
    const request = lines.find((l) => l.msg === 'request');
    expect(request).toMatchObject({
      service: 'issues',
      request_id: 'req-log-1',
      method: 'GET',
      path: '/api/v1/projects',
      status: res.status,
      trace_id: '4bf92f3577b34da6a3ce929d0e0e4736',
      parent_span_id: '00f067aa0ba902b7',
    });
    expect(request!.span_id).toMatch(/^[0-9a-f]{16}$/);
    expect(typeof request!.duration_ms).toBe('number');
  });
});
