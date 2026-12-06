import { testDialect } from '@poietic-tech/issues-db/testing';
import {
  compareIssues,
  type Issue,
  SORT_SENTINELS,
  type SortSpec,
  STATUS_CATEGORIES,
} from '@poietic-tech/issues-schema';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createIssue,
  createIssueType,
  createProject,
  createStatus,
  createUserUnchecked,
  listIssues,
  listStatuses,
  listIssueTypes,
  reorderStatuses,
} from './index.ts';
import { decodeCursor } from './issue-query.ts';
import { createTestContext, type TestContext } from './testing.ts';

/**
 * Sorting by fields that live in another table (ADR 0043): status (category, then workflow position), type (name)
 * and assignee (name, then handle). The server's SQL and `compareIssues` must give the same order, within a
 * project and across projects, with keyset pagination.
 */

let t: TestContext;
let all: Issue[];
const FIELDS = ['status', 'type', 'assignee'] as const;
const DIRS = ['asc', 'desc'] as const;

/** Deterministic PRNG (mulberry32). */
function prng(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let r = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = prng(20261205);
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)]!;

async function everything(project?: string): Promise<Issue[]> {
  return (await listIssues(t.ctx, { ...(project && { project }), limit: 200 })).data;
}

async function sortedIds(sort: SortSpec[], project?: string): Promise<string[]> {
  return (await listIssues(t.ctx, { ...(project && { project }), sort, limit: 200 })).data.map(
    (i) => i.id,
  );
}

beforeAll(async () => {
  t = await createTestContext();
  await createProject(t.ctx, { key: 'SRA', name: 'Sort A' });
  await createProject(t.ctx, { key: 'SRB', name: 'Sort B' });

  // A second started status at the front of A's workflow, and B's workflow reversed: positions alone would
  // interleave categories, so the category has to lead.
  await createStatus(t.ctx, 'SRA', { name: 'Review', category: 'started', position: 0 });
  const b = await listStatuses(t.ctx, 'SRB');
  await reorderStatuses(t.ctx, 'SRB', b.map((s) => s.id).reverse());

  // Type names that tie case-insensitively across projects, and one only B has.
  await createIssueType(t.ctx, 'SRA', { name: 'epic' });
  await createIssueType(t.ctx, 'SRB', { name: 'Epic' });
  await createIssueType(t.ctx, 'SRB', { name: 'chore' });

  // Assignee names that tie case-insensitively (broken by handle), and a name that prefixes another.
  const people = [t.admin.handle, 'member', 'bot'];
  for (const [handle, name] of [
    ['ann', 'ann'],
    ['ann2', 'Ann'],
    ['annb', 'Ann B'],
    ['zed', 'Zed'],
    ['bob', 'bob'],
  ] as const) {
    await createUserUnchecked(t.ctx, { handle, name });
    people.push(handle);
  }

  for (const project of ['SRA', 'SRB']) {
    const statuses = (await listStatuses(t.ctx, project)).map((s) => s.id);
    const types = [null, ...(await listIssueTypes(t.ctx, project)).map((ty) => ty.id)];
    for (let n = 0; n < 24; n++) {
      await createIssue(t.ctx, project, {
        title: `${project} ${n}`,
        status: pick(statuses),
        type: pick(types),
        assignee: pick([null, null, ...people]),
        priority: Math.floor(rand() * 5),
      });
    }
  }
  // Fresh snapshots, so status positions are the current ones.
  all = await everything();
  expect(all).toHaveLength(48);
});
afterAll(() => t.destroy());

describe(`sorting by status, type and assignee (${testDialect()})`, () => {
  it('orders status by category, then workflow position', async () => {
    const ids = await sortedIds([{ field: 'status', dir: 'asc' }]);
    const byId = new Map(all.map((i) => [i.id, i]));
    const categories = ids.map((id) => STATUS_CATEGORIES.indexOf(byId.get(id)!.status.category));
    expect(categories).toEqual([...categories].sort((a, b) => a - b));
    // Within one project and category, the workflow position decides.
    const started = ids
      .map((id) => byId.get(id)!)
      .filter((i) => i.key.startsWith('SRA-') && i.status.category === 'started')
      .map((i) => i.status.name);
    expect(started.indexOf('In Progress')).toBeGreaterThan(started.lastIndexOf('Review'));
  });

  it('puts no type and no assignee last ascending, first descending', async () => {
    const byId = new Map(all.map((i) => [i.id, i]));
    for (const field of ['type', 'assignee'] as const) {
      const asc = (await sortedIds([{ field, dir: 'asc' }])).map((id) => byId.get(id)![field]);
      const firstNone = asc.indexOf(null);
      expect(firstNone).toBeGreaterThan(0);
      expect(asc.slice(firstNone).every((v) => v === null)).toBe(true);
      const desc = (await sortedIds([{ field, dir: 'desc' }])).map((id) => byId.get(id)![field]);
      expect(desc[0]).toBeNull();
    }
  });

  it('orders assignees by lowered name, then handle', async () => {
    const byId = new Map(all.map((i) => [i.id, i]));
    const handles = (await sortedIds([{ field: 'assignee', dir: 'asc' }]))
      .map((id) => byId.get(id)!.assignee?.handle)
      .filter((h): h is string => h !== undefined);
    const order = [...new Set(handles)];
    const expected = ['admin', 'ann', 'ann2', 'annb', 'bob', 'bot', 'member', 'zed'].filter((h) =>
      order.includes(h),
    );
    expect(order).toEqual(expected);
  });

  it('agrees with compareIssues for each field and direction, across and within projects', async () => {
    for (const project of [undefined, 'SRA', 'SRB']) {
      const issues = project ? all.filter((i) => i.key.startsWith(`${project}-`)) : all;
      for (const field of FIELDS)
        for (const dir of DIRS) {
          const sort: SortSpec[] = [{ field, dir }];
          expect({ project, sort, ids: await sortedIds(sort, project) }).toEqual({
            project,
            sort,
            ids: [...issues].sort(compareIssues(sort)).map((i) => i.id),
          });
        }
    }
  });

  it('agrees with compareIssues on combined sorts', async () => {
    const fields = [...FIELDS, 'priority', 'title', 'createdAt'];
    for (let round = 0; round < 30; round++) {
      const sort: SortSpec[] = Array.from({ length: 1 + Math.floor(rand() * 3) }, () => ({
        field: pick(fields),
        dir: pick(DIRS),
      }));
      expect({ sort, ids: await sortedIds(sort) }).toEqual({
        sort,
        ids: [...all].sort(compareIssues(sort)).map((i) => i.id),
      });
    }
  });

  it('pages through every sort with cursors that round-trip the sort values', async () => {
    for (const field of FIELDS)
      for (const dir of DIRS) {
        const sort: SortSpec[] = [
          { field, dir },
          { field: 'priority', dir: 'asc' },
        ];
        const seen: string[] = [];
        let cursor: string | null = null;
        let pages = 0;
        do {
          const page = await listIssues(t.ctx, { sort, limit: 7, cursor });
          seen.push(...page.data.map((i) => i.id));
          cursor = page.nextCursor;
          if (cursor) {
            const decoded = decodeCursor(cursor, 2);
            const last = page.data.at(-1)!;
            const expected =
              field === 'status'
                ? STATUS_CATEGORIES.indexOf(last.status.category) *
                    SORT_SENTINELS.statusCategoryStride +
                  last.status.position
                : last[field] === null
                  ? SORT_SENTINELS.referenceNone
                  : expect.stringMatching(/^0/);
            expect(decoded.v[0]).toEqual(expected);
            expect(decoded.id).toBe(last.id);
          }
          pages++;
        } while (cursor);
        expect(pages).toBe(Math.ceil(all.length / 7));
        expect({ sort, seen }).toEqual({
          sort,
          seen: [...all].sort(compareIssues(sort)).map((i) => i.id),
        });
      }
  });
});
