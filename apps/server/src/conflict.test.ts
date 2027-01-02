import { describe, expect, it } from 'vitest';
import { generateOpenApiDocument } from './app.ts';

/**
 * A write that goes through `guardedWrite` (or `writeTo`) answers 409 CONFLICT when what it was decided on keeps
 * changing. So every operation that isn't a GET declares that, unless it's named here as one that never writes so.
 * A new route fails until it's one or the other.
 */
const NEVER_GUARDED = [
  // Reads, with the filter in the body.
  'POST /issues/search',
  // Sessions and sign-in, which ask no permission before they write.
  'POST /auth/dev-login',
  'POST /auth/sso',
  'POST /auth/logout',
  // Only an app-wide permission, asked once, and a plain write transaction: there is nothing to read again.
  'DELETE /webhooks/{id}',
  'POST /webhooks/{id}/rotate-secret',
  'POST /webhook-deliveries/{id}/redeliver',
  // Sends a ping and writes nothing.
  'POST /webhooks/{id}/test',
];

type Operation = { responses: Record<string, { description: string }> };

const { paths } = generateOpenApiDocument() as {
  paths: Record<string, Record<string, Operation>>;
};
const writes = Object.entries(paths).flatMap(([path, operations]) =>
  Object.entries(operations)
    .filter(([method]) => method !== 'get')
    .map(([method, operation]) => ({ name: `${method.toUpperCase()} ${path}`, operation })),
);
const declaresConflict = (operation: Operation) =>
  /\bCONFLICT\b/.test(operation.responses['409']?.description ?? '');

describe('409 CONFLICT in the API description', () => {
  it('is declared by every write that can answer it', () => {
    const silent = writes
      .filter((w) => !NEVER_GUARDED.includes(w.name) && !declaresConflict(w.operation))
      .map((w) => w.name);
    expect(silent).toEqual([]);
  });

  it('names only operations that exist and declare no conflict as never guarded', () => {
    const undeclared = writes.filter((w) => !declaresConflict(w.operation)).map((w) => w.name);
    expect(NEVER_GUARDED.filter((name) => !undeclared.includes(name))).toEqual([]);
  });
});
