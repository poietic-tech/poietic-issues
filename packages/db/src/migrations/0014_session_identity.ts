import type { Kysely } from 'kysely';
import type { Dialect } from '../dialect.ts';
import { columnTypes } from './helpers.ts';

/**
 * What the identity token that a web session was made from said about the person: their role at the issuer, the
 * issuer's session, when the token expires, and when the person last signed in. All null for a session from before
 * this migration, or one made without the issuer (dev login): such a session works, but doesn't say who it is there.
 */
export function migration0014(dialect: Dialect) {
  const t = columnTypes(dialect);
  const columns = [
    ['auth_role', t.text],
    ['auth_session_id', t.text],
    ['auth_expires_at', t.ts],
    ['auth_time', t.ts],
  ] as const;
  // One statement for each column: SQLite takes no more.
  return {
    async up(db: Kysely<unknown>): Promise<void> {
      for (const [name, type] of columns)
        await db.schema.alterTable('sessions').addColumn(name, type).execute();
    },
    async down(db: Kysely<unknown>): Promise<void> {
      for (const [name] of columns)
        await db.schema.alterTable('sessions').dropColumn(name).execute();
    },
  };
}
