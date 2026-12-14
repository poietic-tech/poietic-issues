import {
  createLogger as createSharedLogger,
  errorFields,
  type Fields,
  type Level,
  type Logger,
  prettySink,
  type Sink,
} from '@poietic-tech/log';

export type { Logger } from '@poietic-tech/log';

/**
 * The tracker's logger: lines in the shared Poietic shape from `@poietic-tech/log`
 * (`ts`, `level`, `service: "issues"`, `msg`, ...), so Loki queries match every other service.
 */
export interface LoggerOptions {
  /** `trace` counts as `debug` and `fatal` as `error`; `silent` drops everything. */
  level?: string;
  /** `json` (one object per line, for log collectors) or `pretty` (compact human-readable lines). */
  format?: 'json' | 'pretty';
  /** Where lines go, instead of the console (tests). */
  sink?: Sink;
}

const LEVELS: Record<string, Level> = {
  trace: 'debug',
  debug: 'debug',
  info: 'info',
  warn: 'warn',
  error: 'error',
  fatal: 'error',
};

const SERVICE = { service: 'issues' } as const;

/** Writes the pretty lines to stdout, as the JSON ones go to the console. */
const stdout = (text: string) => void process.stdout.write(`${text}\n`);

export function createLogger(options: LoggerOptions = {}): Logger {
  if (options.level === 'silent') return silentLogger;
  const sink = options.sink ?? (options.format === 'pretty' ? prettySink(stdout) : undefined);
  return createSharedLogger(SERVICE, {
    ...(sink ? { sink } : {}),
    level: LEVELS[options.level ?? 'info'] ?? 'info',
  });
}

/** A logger that discards everything (the default for embedded apps: tests, CLI local mode). */
export const silentLogger: Logger = createSharedLogger(SERVICE, { sink: () => {} });

/**
 * An error for a log line: its name and code, and (server-side only, never sent to a client)
 * its message and stack, which the operator needs to diagnose it.
 */
export function errFields(error: unknown): Fields {
  const fields = errorFields(error, { message: true });
  if (error instanceof Error && error.stack) fields.error_stack = error.stack;
  return fields;
}
