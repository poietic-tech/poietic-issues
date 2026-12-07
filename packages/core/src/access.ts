import type { Principal } from '@poietic-tech/access';
import { type Database, type Kysely, type RawBuilder, sql } from '@poietic-tech/issues-db';
import { type AccessLevel, issuesPolicy } from '@poietic-tech/issues-schema';
import type { Actor, ServiceContext } from './context.ts';
import { DomainError, forbidden, notFound } from './errors.ts';

export { type AccessLevel, issuesPolicy };

type Exec = Kysely<Database>;

type Role = keyof typeof issuesPolicy.roles;
/** Roles that grant at least `write` (the public floor is only `read`). */
const WRITE_ROLES = (Object.keys(issuesPolicy.roles) as Role[]).filter((r) =>
  issuesPolicy.atLeast(issuesPolicy.levelOfRole(r), 'write'),
);

/** The actor as the access library sees them. */
export function principalOf(actor: Actor): Principal {
  return {
    id: actor.id,
    kind: actor.kind,
    role: actor.role,
    groups: actor.groups,
  };
}

export function atLeast(have: AccessLevel, need: AccessLevel): boolean {
  return issuesPolicy.atLeast(have, need);
}

/** Whether the policy gives a principal the top level everywhere (its admin role or an unrestricted kind). */
const isTop = (p: Principal) => issuesPolicy.resolve(p, { grants: [] }) === issuesPolicy.top;

/**
 * Admins and the system actor: every project at `manage`. Asks the policy (its admin role and unrestricted kinds),
 * so callers can skip the membership queries. An agent inheriting an admin owner's access (ADR 0046) also reaches
 * every project, but isn't unrestricted here: the access functions below find that out with a query.
 */
export function unrestricted(ctx: ServiceContext): boolean {
  return isTop(principalOf(ctx.actor));
}

type Visibility = 'public' | 'private';
type Grant = { to: { user: string } | { group: string }; role: string };

/** The groups column of `sessions` is JSON written at sign-in; anything that isn't an array of strings means none. */
export function parseSessionGroups(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.every((g) => typeof g === 'string') ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * The owner an agent inherits project access from (ADR 0046), as the access library sees them, or null. Only an
 * active agent whose owner or an admin opted it in, and whose owner is active, inherits. The owner's groups are those
 * of their most recent web session, the only place the tracker stores a user's groups: as fresh as the owner's last
 * sign-in or renewal here, and none if the owner has never signed in through the web.
 */
export async function inheritedOwner(ctx: ServiceContext, db: Exec): Promise<Principal | null> {
  if (ctx.actor.kind !== 'agent') return null;
  const owner = await db
    .selectFrom('users as a')
    .innerJoin('users as o', 'o.id', 'a.owner_id')
    .select(['o.id', 'o.kind', 'o.role'])
    .where('a.id', '=', ctx.actor.id)
    .where('a.kind', '=', 'agent')
    .where('a.inherits_owner_access', '=', true)
    .where('a.deactivated_at', 'is', null)
    .where('o.deactivated_at', 'is', null)
    .executeTakeFirst();
  if (!owner) return null;
  const session = await db
    .selectFrom('sessions')
    .select('groups')
    .where('user_id', '=', owner.id)
    .orderBy('created_at', 'desc')
    .orderBy('id')
    .limit(1)
    .executeTakeFirst();
  return {
    id: owner.id,
    kind: owner.kind,
    role: owner.role,
    groups: session ? parseSessionGroups(session.groups) : [],
  };
}

/**
 * Whose access the actor has on projects: their own, plus their owner's for an agent that inherits it (ADR 0046). A
 * project level is the highest any of them reaches, so the owner's memberships, group grants and global admin role
 * (`manage` everywhere) add project access, and only project access: admin-only operations still ask `ctx.actor`.
 */
async function principalsOf(ctx: ServiceContext, db: Exec): Promise<Principal[]> {
  const own = principalOf(ctx.actor);
  const owner = await inheritedOwner(ctx, db);
  return owner ? [own, owner] : [own];
}

/** The user ids and group slugs whose grant rows can match any of the principals (none for anonymous). */
function subjectsOf(principals: readonly Principal[]): { users: string[]; groups: string[] } {
  const users = new Set<string>();
  const groups = new Set<string>();
  for (const p of principals) {
    const s = issuesPolicy.subjects(p);
    for (const u of s.users) users.add(u);
    for (const g of s.groups) groups.add(g);
  }
  return { users: [...users], groups: [...groups] };
}

/**
 * The membership and group-grant rows that can match the principals, keyed by project id: on one project when
 * `projectId` is given, else on every project.
 */
async function grantsOf(
  db: Exec,
  principals: readonly Principal[],
  projectId?: string,
): Promise<Map<string, Grant[]>> {
  const { users, groups } = subjectsOf(principals);
  const out = new Map<string, Grant[]>();
  const add = (id: string, grant: Grant) => {
    const list = out.get(id) ?? [];
    list.push(grant);
    out.set(id, list);
  };
  if (users.length) {
    let q = db
      .selectFrom('project_members')
      .select(['project_id', 'user_id', 'role'])
      .where('user_id', 'in', users);
    if (projectId) q = q.where('project_id', '=', projectId);
    for (const r of await q.execute()) add(r.project_id, { to: { user: r.user_id }, role: r.role });
  }
  if (groups.length) {
    let q = db
      .selectFrom('project_group_grants')
      .select(['project_id', 'group_slug', 'role'])
      .where('group_slug', 'in', groups);
    if (projectId) q = q.where('project_id', '=', projectId);
    for (const r of await q.execute())
      add(r.project_id, { to: { group: r.group_slug }, role: r.role });
  }
  return out;
}

/**
 * The highest level any principal reaches on a project: their grants among `grants` (the policy matches each to its
 * user or group) and the public floor.
 */
function levelOf(
  principals: readonly Principal[],
  visibility: Visibility,
  grants: readonly Grant[] = [],
): AccessLevel {
  const scope = { floor: visibility === 'public' ? 'read' : 'none', grants } as const;
  return issuesPolicy.max(...principals.map((p) => issuesPolicy.resolve(p, scope)));
}

export async function projectLevel(
  ctx: ServiceContext,
  db: Exec,
  project: { id: string; visibility: Visibility },
): Promise<AccessLevel> {
  if (unrestricted(ctx)) return 'manage';
  const principals = await principalsOf(ctx, db);
  if (principals.some(isTop)) return 'manage';
  const grants = await grantsOf(db, principals, project.id);
  return levelOf(principals, project.visibility, grants.get(project.id));
}

/** `projectLevel` for many projects, from one membership query and one group-grant query. Keyed by project id. */
export async function projectLevels(
  ctx: ServiceContext,
  db: Exec,
  projects: ReadonlyArray<{ id: string; visibility: Visibility }>,
): Promise<Map<string, AccessLevel>> {
  if (unrestricted(ctx)) return new Map(projects.map((p) => [p.id, 'manage']));
  if (!projects.length) return new Map();
  const principals = await principalsOf(ctx, db);
  if (principals.some(isTop)) return new Map(projects.map((p) => [p.id, 'manage']));
  const grants = await grantsOf(db, principals);
  return new Map(projects.map((p) => [p.id, levelOf(principals, p.visibility, grants.get(p.id))]));
}

/**
 * Throws unless `have` reaches `need`. Below read, the resource is reported as not found, so private
 * projects don't reveal that they exist. Anonymous actors asking for more than read get UNAUTHENTICATED.
 */
export function requireLevel(
  ctx: ServiceContext,
  have: AccessLevel,
  need: Exclude<AccessLevel, 'none'>,
  what: string,
  ref: string,
): void {
  const outcome = issuesPolicy.check(principalOf(ctx.actor), have, need);
  if (outcome === 'ok') return;
  if (outcome === 'not_found') throw notFound(what, ref);
  if (outcome === 'unauthenticated')
    throw new DomainError('UNAUTHENTICATED', 'Sign in to make changes');
  throw forbidden(
    need === 'manage'
      ? 'Only project managers can do this'
      : 'You have read-only access to this project',
  );
}

/**
 * Ids of projects the actor can read, or `'all'` for admins, the system actor and an agent inheriting an admin
 * owner's access (ADR 0046).
 */
export async function readableProjectIds(ctx: ServiceContext, db: Exec): Promise<'all' | string[]> {
  if (unrestricted(ctx)) return 'all';
  const principals = await principalsOf(ctx, db);
  if (principals.some(isTop)) return 'all';
  const { users, groups } = subjectsOf(principals);
  const rows = await db
    .selectFrom('projects')
    .select('id')
    .where((eb) =>
      eb.or([
        eb('visibility', '=', 'public'),
        ...(users.length
          ? [
              eb(
                'id',
                'in',
                eb.selectFrom('project_members').select('project_id').where('user_id', 'in', users),
              ),
            ]
          : []),
        ...(groups.length
          ? [
              eb(
                'id',
                'in',
                eb
                  .selectFrom('project_group_grants')
                  .select('project_id')
                  .where('group_slug', 'in', groups),
              ),
            ]
          : []),
      ]),
    )
    .execute();
  return rows.map((r) => r.id);
}

/**
 * Ids of projects the actor can write in, or `'all'` as for `readableProjectIds`. Only a membership or group grant
 * gives write (the actor's, or an inheriting agent's owner's), so anonymous actors get none. Used to show soft-deleted
 * content, which needs write.
 */
export async function writableProjectIds(ctx: ServiceContext, db: Exec): Promise<'all' | string[]> {
  if (unrestricted(ctx)) return 'all';
  if (ctx.actor.kind === 'anonymous') return [];
  const principals = await principalsOf(ctx, db);
  if (principals.some(isTop)) return 'all';
  const { users, groups } = subjectsOf(principals);
  const ids = new Set<string>();
  if (users.length) {
    const rows = await db
      .selectFrom('project_members')
      .select('project_id')
      .where('user_id', 'in', users)
      .where('role', 'in', WRITE_ROLES)
      .execute();
    for (const r of rows) ids.add(r.project_id);
  }
  if (groups.length) {
    const viaGroup = await db
      .selectFrom('project_group_grants')
      .select('project_id')
      .where('group_slug', 'in', groups)
      .where('role', 'in', WRITE_ROLES)
      .execute();
    for (const r of viaGroup) ids.add(r.project_id);
  }
  return [...ids];
}

/**
 * Adds "the project id in `column` is readable" to a query (e.g. `'i.project_id'`). Admins and the system
 * actor are unrestricted; an actor who can read nothing gets no rows. Pass `known` to reuse a
 * `readableProjectIds` result.
 */
export async function whereReadable<QB extends { where(expr: RawBuilder<boolean>): QB }>(
  ctx: ServiceContext,
  db: Exec,
  qb: QB,
  column: string,
  known?: 'all' | string[],
): Promise<QB> {
  const readable = known ?? (await readableProjectIds(ctx, db));
  if (readable === 'all') return qb;
  return qb.where(
    readable.length
      ? sql<boolean>`${sql.ref(column)} in (${sql.join(readable.map((id) => sql`${id}`))})`
      : sql<boolean>`1 = 0`,
  );
}
