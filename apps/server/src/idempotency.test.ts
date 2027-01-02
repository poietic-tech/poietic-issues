import { createIssue, createProject, deleteIssue, restoreIssue } from '@poietic-tech/issues-core';
import { createTestContext, type TestContext } from '@poietic-tech/issues-core/testing';
import type { Db } from '@poietic-tech/issues-db';
import { testDialect } from '@poietic-tech/issues-db/testing';
import type { Problem } from '@poietic-tech/issues-schema';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app.ts';

describe(`Idempotency-Key and a 409 (${testDialect()})`, () => {
  let t: TestContext;
  let app: ReturnType<typeof createApp>;
  let issue: string;
  /** While true, another request trashes or restores the issue just before each write transaction. */
  let busy = false;

  const isTrashed = async () =>
    (
      await t.db.kysely
        .selectFrom('issues')
        .select('deleted_at')
        .where('id', '=', issue)
        .executeTakeFirstOrThrow()
    ).deleted_at !== null;
  const meddle = async () => {
    if (!busy) return;
    await ((await isTrashed()) ? restoreIssue(t.ctx, issue) : deleteIssue(t.ctx, issue));
  };

  /** The database, but for what happens before `withWriteTx` opens a connection (SQLite) or transaction (Postgres). */
  function busyDb(db: Db): Db {
    const after = (opener: { execute(run: never): Promise<unknown> }) => ({
      execute: async (run: never) => {
        await meddle();
        return opener.execute(run);
      },
    });
    const kysely = new Proxy(db.kysely, {
      get(target, name) {
        if (name === 'connection') return () => after(target.connection());
        if (name === 'transaction') return () => after(target.transaction());
        const value: unknown = Reflect.get(target, name, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    return new Proxy(db, {
      get: (target, name) =>
        name === 'kysely' ? kysely : (Reflect.get(target, name, target) as unknown),
    });
  }

  beforeAll(async () => {
    t = await createTestContext();
    await createProject(t.ctx, { key: 'IDM', name: 'Idempotent' });
    app = createApp({ db: busyDb(t.db), auth: { mode: 'trusted', actor: 'admin' } });
  });
  beforeEach(async () => {
    issue = (await createIssue(t.ctx, 'IDM', { title: 'one' })).id;
  });
  afterAll(() => t.destroy());

  async function comment(key: string) {
    const res = await app.request(`http://tracker.test/api/v1/issues/${issue}/comments`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key },
      body: JSON.stringify({ body: 'hello' }),
    });
    return {
      status: res.status,
      replayed: res.headers.get('idempotent-replayed') === 'true',
      body: (await res.json()) as Problem & { id?: string },
    };
  }

  it('runs the request again after "this kept changing"', async () => {
    busy = true;
    const refused = await comment('kept-changing').finally(() => (busy = false));
    expect(refused).toEqual({
      status: 409,
      replayed: false,
      body: {
        type: 'urn:tracker:error:CONFLICT',
        title: 'Conflict',
        status: 409,
        code: 'CONFLICT',
        detail: 'This kept changing while your access was being checked. Try again',
        requestId: expect.any(String) as string,
      },
    });
    if (await isTrashed()) await restoreIssue(t.ctx, issue);

    const made = await comment('kept-changing');
    expect(made).toMatchObject({ status: 201, replayed: false });
    // From here on, the key has its answer.
    expect(await comment('kept-changing')).toEqual({ ...made, replayed: true });
  });

  it('replays any other 409', async () => {
    await deleteIssue(t.ctx, issue);
    const refused = await comment('trashed');
    expect(refused).toMatchObject({
      status: 409,
      replayed: false,
      body: { code: 'CONFLICT', detail: 'Cannot comment on a deleted issue' },
    });
    await restoreIssue(t.ctx, issue);
    expect(await comment('trashed')).toEqual({ ...refused, replayed: true });
  });
});
