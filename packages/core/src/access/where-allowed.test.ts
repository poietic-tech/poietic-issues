import { type Filter, matches } from '@poietic-tech/access';
import { sql } from '@poietic-tech/issues-db';
import { createTestDb, type TestDb, testDialect } from '@poietic-tech/issues-db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { whereAllowed } from './where-allowed.ts';

const [a, b, c] = ['prj_a', 'prj_b', 'prj_c'];
const [ada, bob] = ['usr_ada', 'usr_bob'];

const rows = [a, b, c].flatMap((project) =>
  [false, true].flatMap((deleted) =>
    [false, true].flatMap((shared) =>
      [ada, bob, null].map((owner) => ({ project, deleted, shared, owner })),
    ),
  ),
);

const filters: Filter[] = [
  true,
  false,
  { in: [] },
  { in: [a] },
  { any: [{ all: [{ in: [a] }, { fact: 'deleted', is: false }] }, { in: [b] }] },
  {
    all: [
      { in: [a, b] },
      {
        any: [
          { fact: 'shared', is: true },
          { person: 'owner', oneOf: [ada] },
        ],
      },
    ],
  },
  { fact: 'shared', is: false },
  { fact: 'deleted', is: true },
  { person: 'owner', oneOf: [] },
  { person: 'owner', oneOf: [ada, bob] },
  { all: [] },
  { any: [] },
  { all: [{ any: [{ in: [a] }, { in: [c] }] }, { any: [{ in: [b] }, { in: [c] }] }] },
];

describe(`whereAllowed (${testDialect()})`, () => {
  let db: TestDb;

  beforeAll(async () => {
    db = await createTestDb({ migrate: false });
    await db.kysely.schema
      .createTable('things')
      .addColumn('id', 'integer', (col) => col.primaryKey())
      .addColumn('project_id', 'text', (col) => col.notNull())
      .addColumn('owner_id', 'text')
      .addColumn('shared', 'boolean', (col) => col.notNull())
      .addColumn('deleted_at', 'text')
      .execute();
    for (const [id, r] of rows.entries())
      await sql`insert into things (id, project_id, owner_id, shared, deleted_at)
        values (${id}, ${r.project}, ${r.owner}, ${r.shared}, ${r.deleted ? '2026-01-01' : null})`.execute(
        db.kysely,
      );
  });
  afterAll(() => db.destroy());

  it.each(filters.map((f) => [JSON.stringify(f), f] as const))(
    'lets in the rows that match %s',
    async (_, filter) => {
      const allowed = whereAllowed(filter, {
        project: 't.project_id',
        people: { owner: 't.owner_id' },
        flags: {
          deleted: sql<boolean>`t.deleted_at is not null`,
          shared: sql.ref<boolean>('t.shared'),
        },
      });
      // Beside another condition, as a query has it: an `or` inside mustn't get out.
      const found = await sql<{ id: number }>`
        select t.id from things as t where t.id >= 0 and ${allowed} order by t.id`.execute(
        db.kysely,
      );
      const expected = rows.flatMap(({ project, ...facts }, id) =>
        matches(filter, { in: project, ...facts }) ? [id] : [],
      );
      expect(found.rows.map((r) => r.id)).toEqual(expected);
    },
  );

  it('throws for a fact that has no column', () => {
    expect(() => whereAllowed({ fact: 'x', is: true }, { project: 'p' })).toThrow('"x"');
    expect(() => whereAllowed({ person: 'y', oneOf: [ada] }, { project: 'p' })).toThrow('"y"');
    // Even where the rest would decide, and for a name that every object has.
    expect(() =>
      whereAllowed({ any: [true, { fact: 'constructor', is: true }] }, { project: 'p', flags: {} }),
    ).toThrow('constructor');
  });
});
