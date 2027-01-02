import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as core from '../index.ts';

const here = new URL('../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, here), 'utf8');
const services = readdirSync(new URL('services/', here))
  .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
  .map((f) => `services/${f}`);

describe('the sources of the services', () => {
  const LEVELS =
    /projectLevel|requireLevel|readableProjectIds|writableProjectIds|whereReadable|requireAdmin|isAdmin\(|atLeast/;

  it('only own.ts uses the levels and roles of today', () => {
    // services/events.ts is converted next, with the other lists and the stream.
    const converted = ['refs.ts', ...services].filter((f) => f !== 'services/events.ts');
    expect(converted.filter((f) => LEVELS.test(read(f)))).toEqual([]);
  });

  it('every function that writes is among the operations below', () => {
    /** The tracker's own work, which nobody asks for, and a person's own session. */
    const unasked = [
      'applyDirectory',
      'createSession',
      'createUserUnchecked',
      'deleteSession',
      'deliverDueWebhooks',
      'dispatchWebhookEvents',
      'ensureBuiltins',
      'signInWithSso',
    ];
    const operations = read('access-matrix.operations.ts') + read('access/write-operations.ts');
    const writers = services.flatMap((f) =>
      read(f)
        .split(/^export async function /m)
        .slice(1)
        .filter((text) =>
          /\b(guardedWrite|writeTo|patchIssues|withWriteTx)\(/.test(text.split(/^}/m)[0]!),
        )
        .map((text) => /^\w+/.exec(text)![0]),
    );
    expect(writers.length).toBeGreaterThan(40);
    expect(
      writers.filter((name) => !new RegExp(`\\b${name}\\(ctx\\b`).test(operations)).sort(),
    ).toEqual(unasked);
  });

  it('the package exports nothing that writes for anybody, without a check', () => {
    const unchecked = [
      'clearIssueRepo',
      'createDefaultIssueTypes',
      'createUserUnchecked',
      'insertUser',
    ];
    expect(unchecked.filter((name) => name in core)).toEqual([]);
  });
});
