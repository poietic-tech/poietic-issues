import { createLogger, type Level } from '@poietic-tech/log';

/**
 * One JSON line per record on stdout (info) or stderr (warn, error), for
 * `kubectl logs`. Lines are written by @poietic-tech/log, so they share the
 * platform's shape: `ts`, `level`, `msg` (the event), `service`, then fields,
 * with credential-like field names redacted. `event` repeats `msg`, so a
 * query on either finds the line.
 */
export interface Logger {
  info(event: string, fields?: Record<string, unknown>): void;
  warn(event: string, fields?: Record<string, unknown>): void;
  error(event: string, fields?: Record<string, unknown>): void;
}

export function jsonLogger(write: (line: string, level: Level) => void = defaultWrite): Logger {
  const shared = createLogger(
    { service: 'github-sync' },
    { sink: (level, line) => write(line, level) },
  );
  const at =
    (level: 'info' | 'warn' | 'error') =>
    (event: string, fields: Record<string, unknown> = {}) =>
      shared[level](event, { ...fields, event });
  return { info: at('info'), warn: at('warn'), error: at('error') };
}

function defaultWrite(line: string, level: Level): void {
  (level === 'info' || level === 'debug' ? process.stdout : process.stderr).write(`${line}\n`);
}

/** A logger that drops everything, for tests. */
export const silentLogger: Logger = { info() {}, warn() {}, error() {} };

/** An error's message, with its cause, for a log field. */
export function describeError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = error.cause instanceof Error ? ` (cause: ${error.cause.message})` : '';
  return `${error.name}: ${error.message}${cause}`;
}
