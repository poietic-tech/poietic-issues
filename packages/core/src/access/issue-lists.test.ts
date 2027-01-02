import { createTestDb, type TestDb, testDialect } from '@poietic-tech/issues-db/testing';
import type { IssueFilter } from '@poietic-tech/issues-schema';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createContext, type ServiceContext } from '../context.ts';
import { queryIssues } from '../issue-query.ts';
import { listIssues } from '../services/issues.ts';
import { countQueries } from '../testing.ts';
import { createEventWorld, VIEWERS } from './event-world.ts';

describe(`issue lists go by issue.view (${testDialect()})`, () => {
  let db: TestDb;
  beforeAll(async () => {
    db = await createTestDb();
    await createEventWorld(db);
  });
  afterAll(() => db.destroy());

  const as = (viewer: string) => createContext(db, VIEWERS[viewer]!.actor);
  const keys = async (ctx: ServiceContext, more: Parameters<typeof queryIssues>[1] = {}) =>
    (await queryIssues(ctx, { limit: 200, ...more })).data.map((i) => i.key).sort();
  const named = (value: string): IssueFilter => ({
    conditions: [{ field: 'status', op: 'eq', value }],
  });

  it.each(Object.keys(VIEWERS))('a list has what a check allows: %s', async (viewer) => {
    const ctx = as(viewer);
    const rows = await db.kysely
      .selectFrom('issues as i')
      .innerJoin('projects as p', 'p.id', 'i.project_id')
      .select(['p.key', 'i.number', 'i.project_id', 'i.deleted_at'])
      .execute();
    const allowed: string[] = [];
    const live: string[] = [];
    for (const r of rows) {
      const facts = { in: r.project_id, deleted: r.deleted_at !== null };
      if (!(await ctx.permissions.can('issue.view', facts))) continue;
      allowed.push(`${r.key}-${r.number}`);
      if (!facts.deleted) live.push(`${r.key}-${r.number}`);
    }
    expect(await keys(ctx)).toEqual(live.sort());
    expect(await keys(ctx, { includeDeleted: true })).toEqual(allowed.sort());
    for (const p of ['pub', 'prv', 'oth']) {
      const here = (key: string) => key.startsWith(p.toUpperCase());
      const projectId = `prj_${p}`;
      expect(await keys(ctx, { projectId })).toEqual(live.filter(here));
      expect(await keys(ctx, { projectId, includeDeleted: true })).toEqual(allowed.filter(here));
    }
  });

  it('a page costs the same number of queries for one issue and for many', async () => {
    for (const viewer of Object.keys(VIEWERS)) {
      const { db: counted, queries } = countQueries(db);
      const ctx = createContext(counted, VIEWERS[viewer]!.actor);
      const cost = async (limit: number) => {
        const before = queries();
        const { data } = await listIssues(ctx, { limit, sort: [{ field: 'key', dir: 'desc' }] });
        expect(data[0]!.parentId, 'each page has an issue with a parent').not.toBeNull();
        return queries() - before;
      };
      expect(await cost(200), viewer).toBe(await cost(1));
    }
  });

  it('goes by other rules as well: for the rows, the names and the parents', async () => {
    const ctx = as('admin');
    const pub = { in: ['prj_pub'] };
    const answers = { 'issue.view': { all: [pub, { fact: 'deleted', is: false }] } };
    const permissions = {
      ...ctx.permissions,
      filter: async (action: string) => (action in answers ? answers['issue.view'] : pub),
      filters: async (actions: readonly string[]) =>
        Object.fromEntries(actions.map((a) => [a, a in answers ? answers['issue.view'] : pub])),
    } as ServiceContext['permissions'];
    const other = { ...ctx, permissions };
    const shown = ['PUB-1', 'PUB-4', 'PUB-5', 'PUB-6', 'PUB-7'];
    expect(await keys(other, { includeDeleted: true })).toEqual(shown);
    expect(await keys(other, { filter: named('Todo') })).toEqual(shown);
    await db.kysely
      .updateTable('statuses')
      .set({ name: 'Elsewhere' })
      .where('id', '=', 'sts_oth')
      .execute();
    await expect(keys(other, { filter: named('Elsewhere') })).rejects.toThrow('Unknown status');
    expect(await keys(ctx, { filter: named('Elsewhere') })).not.toEqual([]);
    const { data } = await queryIssues(other, { limit: 200 });
    expect(data.find((i) => i.key === 'PUB-5')!.parent).toBeNull(); // in the trash
    expect(data.find((i) => i.key === 'PUB-7')!.parent).toMatchObject({ key: 'PUB-1' });
  });
});
