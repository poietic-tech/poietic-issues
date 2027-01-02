import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as core from '../index.ts';

const here = new URL('../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, here), 'utf8');
const services = readdirSync(new URL('services/', here))
  .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
  .map((f) => `services/${f}`);

/** Today's levels and roles, which only `access/own.ts` turns into answers. */
const LEVELS =
  /projectLevel|requireLevel|readableProjectIds|writableProjectIds|whereReadable|requireAdmin|isAdmin|atLeast|unrestricted\(|principalOf|inheritedOwner|issuesPolicy|actor\.role/;

describe('the sources of core and the server', () => {
  const server = new URL('../../../apps/server/src/', here);
  const sources = [here, server].flatMap((root) =>
    readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
      .map((f) => [root === here ? f : `server/${f}`, readFileSync(new URL(f, root), 'utf8')]),
  ) as [string, string][];

  it('only own.ts uses the levels and roles of today', () => {
    expect(sources.length).toBeGreaterThan(80);
    expect(sources.map(([f]) => f)).toEqual(
      expect.arrayContaining(['services/events.ts', 'server/routes/stream.ts']),
    );
    const using = sources.filter(([, text]) => LEVELS.test(text)).map(([f]) => f);
    expect(using.sort()).toEqual(['access.ts', 'access/own.ts', 'permissions.ts']);
  });

  it('only what is named here imports own.ts', () => {
    const importing = sources.filter(([, text]) => /['"][^'"]*\bown\.ts['"]/.test(text));
    expect(importing.map(([f]) => f).sort()).toEqual([
      'context.ts', // makes the caller's permissions
      // For `assignableUsers`. It goes when authorize answers who can be assigned.
      'services/schema.ts',
    ]);
  });

  it('the package exports none of them', () => {
    expect(Object.keys(core).filter((name) => LEVELS.test(name))).toEqual([]);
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
