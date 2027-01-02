import { type Database, type Kysely, type Tx, withWriteTx } from '@poietic-tech/issues-db';
import {
  APP_ACTIONS,
  type AppAction,
  type CreateUserInput,
  CreateUserInputSchema,
  type Me,
  type UpdateUserInput,
  UpdateUserInputSchema,
  type User,
} from '@poietic-tech/issues-schema';
import type { z } from 'zod';
import { matches } from '@poietic-tech/access';
import { guardedWrite } from '../access/guarded-write.ts';
import { requireAppAction } from '../access/permissions.ts';
import { type Actor, isAnonymous, nowIso, type ServiceContext } from '../context.ts';
import { conflict, forbidden, isUniqueViolation, parseInput, validationError } from '../errors.ts';
import { diff, recordEvent } from '../events.ts';
import { toUser } from '../mappers.ts';
import { findUser, getUserRow } from '../refs.ts';

/** Handles that resolve to something else (`me` is the actor, `system` the system user). */
export const RESERVED_HANDLES: ReadonlySet<string> = new Set(['me', 'system']);

export function toActor(
  user: Pick<User, 'id' | 'handle' | 'name' | 'kind' | 'role'>,
  groups: readonly string[] = [],
): Actor {
  return {
    id: user.id,
    handle: user.handle,
    name: user.name,
    kind: user.kind,
    role: user.role,
    groups,
  };
}

/** The handle of a user's owner, for `toUser`; null when the user has none. */
export async function ownerHandle(
  db: Kysely<Database>,
  ownerId: string | null,
): Promise<string | null> {
  if (!ownerId) return null;
  const owner = await db
    .selectFrom('users')
    .select('handle')
    .where('id', '=', ownerId)
    .executeTakeFirst();
  return owner?.handle ?? null;
}

/** Emails are private: only admins and the user themselves see them (`person.see_email`). */
const withoutEmail = (u: User): User => ({ ...u, email: null });
const isSelf = (ctx: ServiceContext, u: { id: string }) => u.id === ctx.actor.id;

/** Lists users. Deactivated users are included only when asked. */
export async function listUsers(
  ctx: ServiceContext,
  opts: { includeDeactivated?: boolean } = {},
): Promise<User[]> {
  await requireAppAction(ctx, 'app.see_people');
  let q = ctx.db.kysely
    .selectFrom('users as u')
    .leftJoin('users as o', 'o.id', 'u.owner_id')
    .selectAll('u')
    .select('o.handle as owner_handle')
    .where('u.kind', '!=', 'system')
    .orderBy('u.handle');
  if (!opts.includeDeactivated) q = q.where('u.deactivated_at', 'is', null);
  const rows = await q.execute();
  const withEmail = await ctx.permissions.filter('person.see_email');
  return rows.map(({ owner_handle, ...r }) => {
    const user = toUser(r, owner_handle);
    return matches(withEmail, { self: isSelf(ctx, user) }) ? user : withoutEmail(user);
  });
}

/** Gets a user by id, handle, `@handle` or `me`. */
export async function getUser(ctx: ServiceContext, ref: string): Promise<User> {
  await requireAppAction(ctx, 'app.see_people');
  const row = await getUserRow(ctx, ctx.db.kysely, ref);
  const user = toUser(row, await ownerHandle(ctx.db.kysely, row.owner_id));
  const withEmail = await ctx.permissions.can('person.see_email', { self: isSelf(ctx, user) });
  return withEmail ? user : withoutEmail(user);
}

/** Who is asking, with what they can do in the tracker as a whole. */
export async function getMe(ctx: ServiceContext): Promise<Me> {
  if (isAnonymous(ctx)) return { anonymous: true };
  const user = await getUser(ctx, ctx.actor.id);
  const can: AppAction[] = [];
  for (const action of APP_ACTIONS) if (await ctx.permissions.hint(action)) can.push(action);
  return { ...user, can };
}

/** Creates a human or agent user. Admin only. */
export async function createUser(ctx: ServiceContext, input: CreateUserInput): Promise<User> {
  await requireAppAction(ctx, 'app.manage_users');
  const data = parseInput(CreateUserInputSchema, input);
  return createUserUnchecked(ctx, data);
}

/** Creates a user without a permission check (bootstrap / seeding). */
export async function createUserUnchecked(
  ctx: ServiceContext,
  input: CreateUserInput,
): Promise<User> {
  const data = parseInput(CreateUserInputSchema, input);
  try {
    return await withWriteTx(ctx.db, (tx) => insertUser(tx, ctx, data));
  } catch (error) {
    if (isUniqueViolation(error))
      throw conflict(`A user with handle "${data.handle}" or that email already exists`);
    throw error;
  }
}

/** Inserts a user inside an existing write transaction and records `user.created`. */
export async function insertUser(
  tx: Tx,
  ctx: ServiceContext,
  data: z.output<typeof CreateUserInputSchema>,
  opts: { deactivated?: boolean; ownerId?: string } = {},
): Promise<User> {
  const now = nowIso(ctx);
  const row = await tx
    .insertInto('users')
    .values({
      id: ctx.ids('user'),
      handle: data.handle,
      name: data.name,
      email: data.email ?? null,
      kind: data.kind,
      role: data.role,
      avatar_url: data.avatarUrl ?? null,
      created_at: now,
      updated_at: now,
      deactivated_at: opts.deactivated ? now : null,
      owner_id: opts.ownerId ?? null,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
  const user = toUser(row, await ownerHandle(tx, row.owner_id));
  await recordEvent(tx, ctx, 'user.created', { data: { user } });
  return user;
}

/**
 * Updates a user. Admins can change anything, including the handle of a user not linked to an SSO identity; users can
 * change their own name, email and avatar. Whether an agent inherits its owner's project access (ADR 0046) is changed
 * by its owner or an admin, never by the agent itself.
 */
export async function updateUser(
  ctx: ServiceContext,
  ref: string,
  input: UpdateUserInput,
): Promise<User> {
  const patch = parseInput(UpdateUserInputSchema, input);
  if (patch.handle !== undefined && RESERVED_HANDLES.has(patch.handle))
    throw validationError(`"${patch.handle}" is a reserved handle`);
  const manages =
    patch.handle !== undefined || patch.role !== undefined || patch.deactivated !== undefined;
  // The inheritance flag is neither: its own rule below decides, so an agent's owner can change it.
  const profile =
    patch.name !== undefined ||
    patch.email !== undefined ||
    patch.avatarUrl !== undefined ||
    (!manages && patch.inheritsOwnerAccess === undefined);
  // What was decided. The transaction uses it once it has said what is wrong with the request for everybody, and refuses
  // with one and the same FORBIDDEN, to somebody signed out as well.
  let may = { edit: false, manage: false };
  try {
    return await guardedWrite(ctx, {
      async facts(db) {
        const row = await findUser(ctx, db, ref);
        return row ? { self: isSelf(ctx, row) } : null;
      },
      async decide(found) {
        const { can } = ctx.permissions;
        const edit = profile && (await can('person.edit', { self: found?.self ?? false }));
        const manage =
          (manages || patch.inheritsOwnerAccess !== undefined) && (await can('app.manage_users'));
        may = { edit, manage };
      },
      async write(tx) {
        const row = await getUserRow(ctx, tx, ref);
        if (patch.handle !== undefined && row.kind === 'system')
          throw forbidden('The system user cannot be renamed');
        if (patch.handle !== undefined && patch.handle !== row.handle) {
          const linked = await tx
            .selectFrom('user_identities')
            .select('issuer')
            .where('user_id', '=', row.id)
            .executeTakeFirst();
          // The issuer owns a linked user's handle (ADR 0031): the next sign-in or refresh would undo a rename here.
          if (linked)
            throw forbidden(`This user's handle comes from ${linked.issuer}; rename them there`);
        }
        if ((profile && !may.edit) || (manages && !may.manage))
          throw forbidden('You can only edit your own profile');
        if (patch.inheritsOwnerAccess !== undefined) {
          // ADR 0046: the owner or an admin decides, never the agent itself, so an agent can't widen its own reach.
          const owner = row.owner_id !== null && row.owner_id === ctx.actor.id;
          if (isSelf(ctx, row) || (!may.manage && !owner))
            throw forbidden(
              "Only the agent's owner or an admin can change whether it inherits its owner's access",
            );
          if (patch.inheritsOwnerAccess && (row.kind !== 'agent' || row.owner_id === null))
            throw validationError("Only an agent with an owner can inherit its owner's access");
        }
        const owner = await ownerHandle(tx, row.owner_id);
        const before = toUser(row, owner);
        const now = nowIso(ctx);
        const updated = await tx
          .updateTable('users')
          .set({
            ...(patch.handle !== undefined && { handle: patch.handle }),
            ...(patch.name !== undefined && { name: patch.name }),
            ...(patch.email !== undefined && { email: patch.email }),
            ...(patch.role !== undefined && { role: patch.role }),
            ...(patch.avatarUrl !== undefined && { avatar_url: patch.avatarUrl }),
            ...(patch.deactivated !== undefined && {
              deactivated_at: patch.deactivated ? now : null,
            }),
            ...(patch.inheritsOwnerAccess !== undefined && {
              inherits_owner_access: patch.inheritsOwnerAccess,
            }),
            updated_at: now,
          })
          .where('id', '=', row.id)
          .returningAll()
          .executeTakeFirstOrThrow();
        const user = toUser(updated, owner);
        const changes = diff(before, user, [
          'handle',
          'name',
          'email',
          'role',
          'avatarUrl',
          'deactivatedAt',
          'inheritsOwnerAccess',
        ]);
        if (Object.keys(changes).length > 0)
          await recordEvent(tx, ctx, 'user.updated', { data: { user, changes } });
        return user;
      },
    });
  } catch (error) {
    if (isUniqueViolation(error))
      throw conflict(`A user with handle "${patch.handle}" already exists`);
    throw error;
  }
}
