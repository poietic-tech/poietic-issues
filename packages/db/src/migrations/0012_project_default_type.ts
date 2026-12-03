import type { Kysely } from 'kysely';
import type { Dialect } from '../dialect.ts';
import { columnTypes } from './helpers.ts';

/**
 * A project's default issue type (ADR 0040): the type a new issue gets when its creator gives none. Null (every
 * existing project) keeps the old behaviour. Deleting the type clears it.
 */
export function migration0012(dialect: Dialect) {
  const t = columnTypes(dialect);
  return {
    async up(db: Kysely<unknown>): Promise<void> {
      await db.schema
        .alterTable('projects')
        .addColumn('default_type_id', t.id, (c) =>
          c.references('issue_types.id').onDelete('set null'),
        )
        .execute();
    },
    async down(db: Kysely<unknown>): Promise<void> {
      await db.schema.alterTable('projects').dropColumn('default_type_id').execute();
    },
  };
}
