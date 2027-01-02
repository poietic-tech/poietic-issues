import { ERROR_CODES, type ErrorCode, type FieldError } from '@poietic-tech/issues-schema';
import type { z } from 'zod';

/**
 * The one error type services throw for expected failures. Transports map `code` to HTTP status
 * (`ERROR_CODES[code].status`) and CLI exit codes (`ERROR_CODES[code].exit`). Anything else is a bug (INTERNAL).
 */
export class DomainError extends Error {
  readonly code: ErrorCode;
  readonly errors: FieldError[] | undefined;
  /**
   * The user handle this failure turned on, when it was one that matched nobody. Handles are the issuer's and the
   * local copy can lag a rename, so the server may refresh it from the directory and try once more (ADR 0038).
   */
  unknownHandle: string | undefined;
  /**
   * Whether the same request may well succeed if it is sent again, so that the server doesn't keep this answer for its
   * `Idempotency-Key`. It isn't part of the response.
   */
  readonly retry: boolean;

  constructor(
    code: ErrorCode,
    message: string,
    errors?: FieldError[],
    { retry = false }: { retry?: boolean } = {},
  ) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
    this.errors = errors;
    this.unknownHandle = undefined;
    this.retry = retry;
  }

  get status(): number {
    return ERROR_CODES[this.code].status;
  }
}

/** Marks `error` as turning on a handle that matched no user (ADR 0038). */
export function withUnknownHandle(error: DomainError, handle: string): DomainError {
  error.unknownHandle = handle;
  return error;
}

/** The handle that matched no user, when `error` turned on one (ADR 0038). */
export const unknownHandleOf = (error: unknown): string | undefined =>
  error instanceof DomainError ? error.unknownHandle : undefined;

export const notFound = (what: string, ref: string) =>
  new DomainError('NOT_FOUND', `${what} "${ref}" not found`);
export const conflict = (message: string) => new DomainError('CONFLICT', message);
export const forbidden = (message = 'You do not have permission to do this') =>
  new DomainError('FORBIDDEN', message);
export const invalidRelation = (message: string) => new DomainError('INVALID_RELATION', message);
export const validationError = (message: string, errors?: FieldError[]) =>
  new DomainError('VALIDATION_FAILED', message, errors);

export function zodIssuesToFieldErrors(error: z.ZodError): FieldError[] {
  return error.issues.map((issue) => ({
    path: issue.path.join('.') || '(root)',
    message: issue.message,
  }));
}

/** Parses service input with a Zod schema, throwing VALIDATION_FAILED with per-field errors. */
export function parseInput<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const result = schema.safeParse(input);
  if (!result.success) {
    const errors = zodIssuesToFieldErrors(result.error);
    throw validationError(errors.map((e) => `${e.path}: ${e.message}`).join('; '), errors);
  }
  return result.data;
}

/** Maps unique-constraint violations from either dialect to CONFLICT. */
export function isUniqueViolation(error: unknown): boolean {
  const e = error as { code?: string; message?: string };
  return (
    e?.code === '23505' ||
    e?.code === 'SQLITE_CONSTRAINT_UNIQUE' ||
    e?.code === 'SQLITE_CONSTRAINT_PRIMARYKEY'
  );
}
