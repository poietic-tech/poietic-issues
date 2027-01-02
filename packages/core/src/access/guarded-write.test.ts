import { type Database, type Kysely, type Tx, withWriteTx } from '@poietic-tech/issues-db';
import { testDialect } from '@poietic-tech/issues-db/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { notFound } from '../errors.ts';
import { createIssue } from '../services/issues.ts';
import { createProject } from '../services/projects.ts';
import { createTestContext, type TestContext } from '../testing.ts';
import { guardedWrite } from './guarded-write.ts';

interface Facts {
  id: string;
  deleted: boolean;
}

describe(`guardedWrite (${testDialect()})`, () => {
  let t: TestContext;
  let id: string;

  beforeAll(async () => {
    t = await createTestContext();
    await createProject(t.ctx, { key: 'GW', name: 'Guarded' });
  });
  beforeEach(async () => {
    id = (await createIssue(t.ctx, 'GW', { title: 'before' })).id;
  });
  afterAll(() => t.destroy());

  const row = (db: Kysely<Database> = t.db.kysely) =>
    db.selectFrom('issues').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
  const facts = async (db: Kysely<Database>): Promise<Facts> => ({
    id,
    deleted: (await row(db)).deleted_at !== null,
  });
  /** As another request would, in a transaction of its own. */
  const trash = (deleted: boolean) =>
    withWriteTx(t.db, (tx) =>
      tx
        .updateTable('issues')
        .set({ deleted_at: deleted ? t.ctx.clock.now().toISOString() : null })
        .where('id', '=', id)
        .execute(),
    );
  const rename = async (tx: Tx) => {
    await tx.updateTable('issues').set({ title: 'after' }).where('id', '=', id).execute();
    return 'done';
  };

  it('decides once and writes once when nothing changed', async () => {
    const decided: Facts[] = [];
    const result = await guardedWrite(t.ctx, {
      facts,
      decide: async (f) => void decided.push(f),
      write: rename,
    });
    expect(result).toBe('done');
    expect(decided).toEqual([{ id, deleted: false }]);
    expect((await row()).title).toBe('after');
  });

  it('decides again when the issue went to the trash meanwhile', async () => {
    const decided: Facts[] = [];
    const written: Facts[] = [];
    await guardedWrite(t.ctx, {
      facts,
      async decide(f) {
        decided.push(f);
        if (decided.length === 1) await trash(true);
      },
      async write(_tx, f) {
        written.push(f);
      },
    });
    expect(decided).toEqual([
      { id, deleted: false },
      { id, deleted: true },
    ]);
    expect(written).toEqual([{ id, deleted: true }]);
  });

  it('compares with what was read, whatever `decide` does to it', async () => {
    let decisions = 0;
    const written: Facts[] = [];
    await guardedWrite(t.ctx, {
      facts,
      async decide(f) {
        if (++decisions > 1) return;
        await trash(true);
        f.deleted = true; // as it is now, which isn't what was decided on
      },
      async write(_tx, f) {
        written.push(f);
      },
    });
    expect(decisions).toBe(2);
    expect(written).toEqual([{ id, deleted: true }]);
  });

  it('takes only facts that are plain JSON', () => {
    const steps = { decide: async () => {}, write: async () => {} };
    // Never run: these are for the type check.
    const wrong = () => [
      // @ts-expect-error a Set is `{}` in JSON
      guardedWrite(t.ctx, { ...steps, facts: async () => ({ ids: new Set(['a']) }) }),
      // @ts-expect-error a Map is, too
      guardedWrite(t.ctx, { ...steps, facts: async () => new Map([['a', 1]]) }),
    ];
    expect(wrong).toBeTypeOf('function');
  });

  it('writes nothing if the second decision is no', async () => {
    await expect(
      guardedWrite(t.ctx, {
        facts,
        async decide(f) {
          if (f.deleted) throw notFound('Issue', f.id);
          await trash(true);
        },
        write: rename,
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect((await row()).title).toBe('before');
  });

  it('is a CONFLICT when the facts change three times', async () => {
    let decisions = 0;
    await expect(
      guardedWrite(t.ctx, {
        facts,
        async decide(f) {
          decisions++;
          await trash(!f.deleted);
        },
        write: rename,
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT', retry: true });
    expect(decisions).toBe(3);
    expect((await row()).title).toBe('before');
  });

  it('holds no transaction while it decides', async () => {
    let other = '';
    await guardedWrite(t.ctx, {
      facts,
      async decide() {
        // It would wait for ever if the lock were held. A question is asked through `ctx.db` as well.
        other = await withWriteTx(t.db, async (tx) => (await row(tx)).title);
        expect(await t.ctx.permissions.can('issue.edit', await issueFacts())).toBe(true);
      },
      write: rename,
    });
    expect(other).toBe('before');
    expect((await row()).title).toBe('after');
  });
  const issueFacts = async () => ({ in: (await row()).project_id, deleted: false });

  it('leaves everything as it was when the write fails', async () => {
    await expect(
      guardedWrite(t.ctx, {
        facts,
        decide: async () => {},
        async write(tx) {
          await rename(tx);
          throw new Error('no');
        },
      }),
    ).rejects.toThrow('no');
    expect((await row()).title).toBe('before');
  });
});
