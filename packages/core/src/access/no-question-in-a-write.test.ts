import { withWriteTx } from '@poietic-tech/issues-db';
import { testDialect } from '@poietic-tech/issues-db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OPERATIONS } from '../access-matrix.operations.ts';
import type { ServiceContext } from '../context.ts';
import { DomainError } from '../errors.ts';
import { createTestContext, type TestContext } from '../testing.ts';
import type { Permissions } from './permissions.ts';
import { createRoles, type Roles, WRITES } from './write-operations.ts';

describe(`inside a write transaction (${testDialect()})`, () => {
  let t: TestContext;
  let people: Roles['people'];
  let world: Roles['world'];
  beforeAll(async () => {
    t = await createTestContext();
    ({ people, world } = await createRoles(t, 'NQ'));
  });
  afterAll(() => t.destroy());

  /** The caller, whose permissions note every question that is asked while a write transaction is open. */
  function watched(ctx: ServiceContext) {
    let open = 0;
    const inside: string[] = [];
    const during =
      <A extends unknown[], R>(run: (...args: A) => Promise<R>) =>
      async (...args: A): Promise<R> => {
        open++;
        try {
          return await run(...args);
        } finally {
          open--;
        }
      };
    const { kysely } = ctx.db;
    // What `withWriteTx` opens: a connection on SQLite, a transaction on Postgres.
    const opener = (target: { execute: (run: never) => Promise<unknown> }) => ({
      execute: (run: (tx: never) => Promise<unknown>) =>
        target.execute(during(run) as unknown as never),
    });
    const db = new Proxy(ctx.db, {
      get: (target, name) =>
        name !== 'kysely'
          ? Reflect.get(target, name, target)
          : new Proxy(kysely, {
              get(k, method) {
                if (method === 'connection') return () => opener(k.connection());
                if (method === 'transaction') return () => opener(k.transaction());
                const value: unknown = Reflect.get(k, method, k);
                return typeof value === 'function' ? value.bind(k) : value;
              },
            }),
    });
    const asks = (name: string) => {
      if (open === 0) return;
      inside.push(name);
      throw new Error(`Asked ${name} inside a write transaction`);
    };
    const { permissions } = ctx;
    const guarded: Permissions = {
      check: async (action, q) => (asks(`check ${action}`), permissions.check(action, q)),
      can: async (action, q) => (asks(`can ${action}`), permissions.can(action, q)),
      hint: async (action, q) => (asks(`hint ${action}`), permissions.hint(action, q)),
      hints: async (actions, ids) => (asks(`hints ${actions}`), permissions.hints(actions, ids)),
      filters: async (actions) => (asks(`filters ${actions}`), permissions.filters(actions)),
      filter: async (action) => (asks(`filter ${action}`), permissions.filter(action)),
      goodUntil: async () => (asks('goodUntil'), permissions.goodUntil()),
    };
    return { ctx: { ...ctx, db, permissions: guarded }, inside };
  }

  it.each([...OPERATIONS, ...WRITES].map((op) => [op.name, op] as const))(
    'nothing is asked: %s',
    async (_, op) => {
      // An admin may do all of it. The others take the ways that an admin doesn't, and may be refused.
      for (const caller of [t.ctx, people.manager, people.editor]) {
        const { ctx, inside } = watched(caller);
        const refused = await op.run(ctx, await world(caller)).then(
          () => null,
          (e: unknown) => e,
        );
        expect(inside).toEqual([]);
        if (caller === t.ctx) expect(refused).toBeNull();
        else if (refused !== null) expect(refused).toBeInstanceOf(DomainError);
      }
    },
  );

  it('a question there would be noticed', async () => {
    const { ctx, inside } = watched(t.ctx);
    const ask = () => ctx.permissions.can('app.see_people');
    expect(await ask()).toBe(true);
    await expect(withWriteTx(ctx.db, ask)).rejects.toThrow('inside a write transaction');
    expect(inside).toEqual(['can app.see_people']);
  });
});
