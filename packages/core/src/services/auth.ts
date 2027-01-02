import { createHash, randomBytes } from 'node:crypto';
import { withWriteTx } from '@poietic-tech/issues-db';
import { parseSessionGroups } from '../access.ts';
import { type Actor, type ServiceContext } from '../context.ts';
import { getUserRow } from '../refs.ts';
import { toActor } from './users.ts';

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** What a session keeps of the identity token it was made from. Times are Unix seconds. */
export interface SessionAuth {
  /** The issuer's role, not the tracker's. */
  role: string;
  sessionId: string;
  expiresAt: number;
  /** When the person last signed in, if the token says. */
  authTime: number | null;
}

/** Who a session is at the issuer. What the session doesn't say is null. */
export interface SessionIdentity {
  /** The issuer's id of the person. */
  subject: string | null;
  /** The tracker's name for them. */
  name: string;
  groups: readonly string[];
  role: string | null;
  sessionId: string | null;
  expiresAt: number | null;
  authTime: number | null;
}

const toIso = (seconds: number) => new Date(seconds * 1000).toISOString();
const toSeconds = (iso: string | null) => (iso === null ? null : Date.parse(iso) / 1000);

/**
 * Creates a web session lasting `ttlMs` (30 days by default; SSO sign-ins pass a short one and renew it) and returns
 * the cookie value (only its hash is stored). The user's expired sessions are dropped on the way, so short sessions
 * renewed all day do not pile up.
 */
export async function createSession(
  ctx: Pick<ServiceContext, 'db' | 'clock'>,
  userId: string,
  ttlMs: number = SESSION_TTL_MS,
  groups: readonly string[] = [],
  auth: SessionAuth | null = null,
): Promise<{ cookie: string; expiresAt: string }> {
  const cookie = randomBytes(32).toString('base64url');
  const now = ctx.clock.now();
  const expiresAt = new Date(now.getTime() + ttlMs).toISOString();
  await withWriteTx(ctx.db, async (tx) => {
    await tx
      .deleteFrom('sessions')
      .where('user_id', '=', userId)
      .where('expires_at', '<=', now.toISOString())
      .execute();
    await tx
      .insertInto('sessions')
      .values({
        id: sha256(cookie),
        user_id: userId,
        created_at: now.toISOString(),
        expires_at: expiresAt,
        groups: JSON.stringify(groups),
        auth_role: auth?.role ?? null,
        auth_session_id: auth?.sessionId ?? null,
        auth_expires_at: auth && toIso(auth.expiresAt),
        auth_time: auth && auth.authTime !== null ? toIso(auth.authTime) : null,
      })
      .execute();
  });
  return { cookie, expiresAt };
}

/**
 * The session's user, who that is at `issuer`, and when the session ends, or null for an unknown, expired or
 * deactivated one. Without an issuer, or if the user has more than one identity there, the subject is null.
 */
export async function authenticateSession(
  ctx: Pick<ServiceContext, 'db' | 'clock'>,
  cookie: string,
  issuer?: string,
): Promise<{ actor: Actor; identity: SessionIdentity; expiresAt: string } | null> {
  const rows = await ctx.db.kysely
    .selectFrom('sessions')
    .innerJoin('users', 'users.id', 'sessions.user_id')
    .selectAll('users')
    .leftJoin('user_identities', (join) =>
      join
        .onRef('user_identities.user_id', '=', 'users.id')
        .on('user_identities.issuer', '=', issuer ?? ''),
    )
    .select([
      'sessions.expires_at as session_expires_at',
      'sessions.groups as session_groups',
      'sessions.auth_role',
      'sessions.auth_session_id',
      'sessions.auth_expires_at',
      'sessions.auth_time',
      'user_identities.subject',
    ])
    .where('sessions.id', '=', sha256(cookie))
    .execute();
  const row = rows[0];
  if (!row || row.deactivated_at || row.session_expires_at <= ctx.clock.now().toISOString())
    return null;
  const groups = parseSessionGroups(row.session_groups);
  return {
    actor: toActor(row, groups),
    identity: {
      subject: rows.length === 1 ? row.subject : null,
      name: row.name,
      groups,
      role: row.auth_role,
      sessionId: row.auth_session_id,
      expiresAt: toSeconds(row.auth_expires_at),
      authTime: toSeconds(row.auth_time),
    },
    expiresAt: row.session_expires_at,
  };
}

export async function deleteSession(
  ctx: Pick<ServiceContext, 'db'>,
  cookie: string,
): Promise<void> {
  await withWriteTx(ctx.db, (tx) =>
    tx.deleteFrom('sessions').where('id', '=', sha256(cookie)).execute(),
  );
}

/** Resolves a user for dev login / trusted local mode. Returns null if missing or deactivated. */
export async function actorForUser(
  ctx: Pick<ServiceContext, 'db' | 'actor'>,
  ref: string,
): Promise<Actor | null> {
  const row = await getUserRow(ctx, ctx.db.kysely, ref).catch(() => undefined);
  if (!row || row.deactivated_at) return null;
  return toActor(row);
}
