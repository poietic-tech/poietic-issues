import type { Kysely } from 'kysely';
import type { Dialect } from '../dialect.ts';
import { columnTypes } from './helpers.ts';

/**
 * Whether an agent also gets its owner's project access (ADR 0046). Off for every existing user, so nothing changes
 * until an owner or an admin opts an agent in.
 */
export function migration0013(dialect: Dialect) {
  const t = columnTypes(dialect);
  return {
    async up(db: Kysely<unknown>): Promise<void> {
      await db.schema
        .alterTable('users')
        .addColumn('inherits_owner_access', t.bool, (c) =>
          c.notNull().defaultTo(dialect === 'postgres' ? false : 0),
        )
        .execute();
    },
    async down(db: Kysely<unknown>): Promise<void> {
      await db.schema.alterTable('users').dropColumn('inherits_owner_access').execute();
    },
  };
}
