import { type Tx, withWriteTx } from '@poietic-tech/issues-db';
import { CreateUserInputSchema, type User } from '@poietic-tech/issues-schema';
import { nowIso, type ServiceContext } from '../context.ts';
import { forbidden } from '../errors.ts';
import { toUser } from '../mappers.ts';
import { authHandle, freeAuthHandle, setHandle, unlinked } from './handles.ts';
import { insertUser, RESERVED_HANDLES } from './users.ts';

/** A verified identity from an SSO issuer's token. */
export interface SsoIdentity {
  issuer: string;
  subject: string;
  /** Display name from the token; used only when the user is first created. */
  name: string;
  /** The issuer's handle (ADR 0031), copied on every sign-in; absent from tokens minted before the issuer had one. */
  handle?: string | null | undefined;
  /** The issuer's role claim; equal to `adminRole` makes a new human an active admin. Ignored for agents. */
  role: string;
  /** The issuer's group slugs. Membership of `memberGroup` makes a new human an active member (ADR 0026). */
  groups: readonly string[];
  /** A person, or an agent acting for one (ADR 0023). */
  kind: 'human' | 'agent';
  /** For an agent, the owner's subject at the same issuer; null for a person, and for a system bot: nobody owns it. */
  owner: string | null;
}

export interface SsoSignIn {
  user: User;
  /**
   * `pending` until an admin reactivates the user (an agent created while its owner was inactive starts pending too).
   * `owner_inactive`: an active agent whose owner is deactivated, so it may not act until the owner is reactivated.
   */
  status: 'active' | 'pending' | 'owner_inactive';
}

const HANDLE_MAX = 30;

/** Derives a handle from a display name: lowercase ASCII letters, digits, `-` and `_`; `user` if nothing usable remains. */
export function handleFromName(name: string): string {
  const slug = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, HANDLE_MAX)
    .replace(/[-_]+$/, '');
  return slug.length >= 2 && !RESERVED_HANDLES.has(slug) ? slug : 'user';
}

/** The first free handle derived from a display name: `ada`, else `ada-2`, `ada-3`, … */
export async function freeHandle(tx: Tx, name: string): Promise<string> {
  const base = handleFromName(name);
  const taken = new Set(
    (
      await tx
        .selectFrom('users')
        .select('handle')
        .where((eb) => eb.or([eb('handle', '=', base), eb('handle', 'like', `${base}-%`)]))
        .execute()
    ).map((r) => r.handle.toLowerCase()),
  );
  let handle = base;
  for (let n = 2; taken.has(handle); n++) handle = `${base}-${n}`;
  return handle;
}

/**
 * Maps an SSO identity to its poietic-issues user, creating one on first sign-in. Role and name are fixed at creation:
 * later sign-ins never re-derive privilege or access from the token. The handle is the issuer's (ADR 0031), copied on
 * every sign-in: an unlinked account holding it is renamed `<handle>-legacy`, while a linked holder keeps it until the
 * directory refresh moves it, so meanwhile a new user is suffixed (`ada-2`) and a known one keeps its old handle. A
 * token without a handle derives one from the name, as before. A new human is an active admin when its role is
 * `adminRole`, an active member when it is in `memberGroup`, and otherwise starts deactivated (pending).
 *
 * An agent becomes a `kind: 'agent'` member owned by the user its `owner` subject maps to, active exactly when that
 * owner is. An agent whose owner has never signed in is refused, so there are no orphan agents. A known agent may act
 * only while both it and its owner are active.
 *
 * A system bot is an agent without an `owner`. A new one is an active member at once. One that is known here keeps its
 * user as it is, with the owner that it has here. If it has none and its token names one, that owner is looked up at
 * every sign-in, and the rules above hold for it. That owner isn't saved: an identity token names whoever answers for
 * a system bot as its owner, and nobody owns a system bot.
 */
export async function signInWithSso(
  ctx: ServiceContext,
  identity: SsoIdentity,
  opts: {
    adminRole: string;
    /** A group whose members are created as active members instead of pending. Unset: nobody is. */
    memberGroup?: string | undefined;
  },
): Promise<SsoSignIn> {
  const wanted = authHandle(identity.handle);
  const settled = (known: SsoSignIn) => !wanted || known.user.handle === wanted;
  // Every identity-token request lands here, so a known identity is resolved without taking the write lock.
  const known = await findIdentity(ctx.db.kysely, identity);
  if (known && settled(known)) return known;
  return withWriteTx(ctx.db, async (tx) => {
    const raced = await findIdentity(tx, identity);
    if (raced) {
      if (settled(raced) || !(await freeAuthHandle(tx, ctx, wanted!, unlinked))) return raced;
      return { ...raced, user: await setHandle(tx, ctx, raced.user.id, wanted!) };
    }

    let owner: { id: string; deactivated_at: string | null } | undefined;
    const systemBot = identity.kind === 'agent' && identity.owner === null;
    if (identity.kind === 'agent' && !systemBot) {
      owner = await findOwner(tx, identity);
    }

    const handle =
      wanted && (await freeAuthHandle(tx, ctx, wanted, unlinked))
        ? wanted
        : await freeHandle(tx, wanted ?? identity.name);

    const admin = identity.kind === 'human' && identity.role === opts.adminRole;
    const member =
      identity.kind === 'human' &&
      opts.memberGroup !== undefined &&
      identity.groups.includes(opts.memberGroup);
    const active = owner ? !owner.deactivated_at : systemBot || admin || member;
    const data = CreateUserInputSchema.parse({
      handle,
      name: identity.name.trim().slice(0, 100) || (identity.kind === 'agent' ? 'Agent' : 'User'),
      kind: identity.kind,
      role: admin ? 'admin' : 'member',
    });
    const user = await insertUser(tx, ctx, data, {
      deactivated: !active,
      ...(owner && { ownerId: owner.id }),
    });
    await tx
      .insertInto('user_identities')
      .values({
        issuer: identity.issuer,
        subject: identity.subject,
        user_id: user.id,
        created_at: nowIso(ctx),
      })
      .execute();
    return { user, status: active ? 'active' : 'pending' };
  });
}

/** The user whom an agent's `owner` maps to. Throws FORBIDDEN if they have never signed in here. */
async function findOwner(
  db: Tx,
  identity: SsoIdentity,
): Promise<{ id: string; deactivated_at: string | null }> {
  const owner = await db
    .selectFrom('user_identities')
    .innerJoin('users', 'users.id', 'user_identities.user_id')
    .select(['users.id', 'users.deactivated_at'])
    .where('user_identities.issuer', '=', identity.issuer)
    .where('user_identities.subject', '=', identity.owner ?? '')
    .executeTakeFirst();
  if (!owner)
    throw forbidden(
      "This agent's owner has never signed in here. The owner must sign in before their agents can act.",
    );
  return owner;
}

/**
 * The user of a known identity, and whether it may act. Throws as `findOwner` does, for an owner that only the token
 * names.
 */
async function findIdentity(db: Tx, identity: SsoIdentity): Promise<SsoSignIn | undefined> {
  const row = await db
    .selectFrom('user_identities')
    .innerJoin('users', 'users.id', 'user_identities.user_id')
    .leftJoin('users as owners', 'owners.id', 'users.owner_id')
    .selectAll('users')
    .select(['owners.deactivated_at as owner_deactivated_at', 'owners.handle as owner_handle'])
    .where('user_identities.issuer', '=', identity.issuer)
    .where('user_identities.subject', '=', identity.subject)
    .executeTakeFirst();
  if (!row) return undefined;
  const { owner_deactivated_at, owner_handle, ...user } = row;
  const ownerDeactivated =
    user.owner_id === null && identity.kind === 'agent' && identity.owner !== null
      ? (await findOwner(db, identity)).deactivated_at
      : owner_deactivated_at;
  return {
    user: toUser(user, owner_handle),
    status: user.deactivated_at ? 'pending' : ownerDeactivated ? 'owner_inactive' : 'active',
  };
}
