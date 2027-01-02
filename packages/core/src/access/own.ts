import {
  accessFor,
  type ActionList,
  createAccess,
  type Filter,
  matches,
  type Outcome,
  type Question,
  type Rules,
} from '@poietic-tech/access';
import type { IssuesAction, ProjectAction } from '@poietic-tech/issues-schema';
import {
  type AccessLevel,
  atLeast,
  projectLevel,
  projectLevels,
  readableProjectIds,
  writableProjectIds,
} from '../access.ts';
import type { ServiceContext } from '../context.ts';
import { isAdmin } from '../permissions.ts';
import actions from './actions.json' with { type: 'json' };
import type { Permissions } from './permissions.ts';
import rules from './rules.json' with { type: 'json' };

/**
 * Today's rules (ADR 0021, 0031 and 0046): levels on projects and the tracker's own admin role, as answers to questions
 * about actions. Each action has one rule, from which both `check` and `filter` come, so that a list can't show what a
 * check would refuse.
 */

/** Who is asking. An agent's `admin` is its own role: from its owner it inherits levels on projects only. */
interface Who {
  admin: boolean;
  /** Null for somebody signed out, who has nothing of their own. */
  id: string | null;
}

type Level = Exclude<AccessLevel, 'none'>;

interface Reach extends Who {
  /** Where the caller has at least this level. */
  at(level: Level): Promise<Filter>;
}

const all = (...of: Filter[]): Filter => {
  const left = of.filter((f) => f !== true);
  return left.includes(false) ? false : left.length > 1 ? { all: left } : (left[0] ?? true);
};
const any = (...of: Filter[]): Filter => {
  const left = of.filter((f) => f !== false);
  return left.includes(true) ? true : left.length > 1 ? { any: left } : (left[0] ?? false);
};
const fact = (name: string, is: boolean): Filter => ({ fact: name, is });
const isCaller = (name: string, { id }: Who): Filter =>
  id !== null && { person: name, oneOf: [id] };

const adminOnly = ({ admin }: Who): Filter => admin;
const selfOrAdmin = ({ admin, id }: Who): Filter => admin || (id !== null && fact('self', true));

/** These look only at who is asking, before anything is looked up, so none of them says "not found". */
const BY_ROLE = {
  'app.see_people': ({ id }) => id !== null,
  'app.create_project': adminOnly,
  'app.manage_users': adminOnly,
  'app.manage_webhooks': adminOnly,
  'project.archive': adminOnly,
  'issue.purge': adminOnly,
  'saved_view.delete_last_shared': adminOnly,
  'person.edit': selfOrAdmin,
  'person.see_email': selfOrAdmin,
} satisfies Partial<Record<IssuesAction, (who: Who) => Filter>>;

const level = (need: Level) => (r: Reach) => r.at(need);
/** What was deleted is there only for those who can write. */
const unlessDeleted =
  (...deleted: string[]) =>
  async (r: Reach) =>
    any(all(await r.at('read'), ...deleted.map((name) => fact(name, false))), await r.at('write'));
const ownOrManaged = (owner: string) => async (r: Reach) =>
  any(await r.at('manage'), all(await r.at('write'), isCaller(owner, r)));

type ByProject = Exclude<IssuesAction, keyof typeof BY_ROLE>;
const BY_PROJECT: Record<ByProject, (r: Reach) => Promise<Filter>> = {
  'project.view': level('read'),
  'project.comment': level('write'),
  'project.edit': level('write'),
  'project.moderate': level('manage'),
  'project.configure': level('manage'),
  'project.share': level('manage'),
  'project.save_view': async (r) => all(r.id !== null, await r.at('read')),
  'issue.view': unlessDeleted('deleted'),
  'issue.edit': level('write'),
  'comment.view': unlessDeleted('issue.deleted', 'removed'),
  'comment.edit': ownOrManaged('author'),
  'attachment.view': unlessDeleted('issue.deleted', 'on_removed_comment'),
  'attachment.delete': ownOrManaged('uploader'),
  // Admins get no more here than managers: a personal view is its owner's alone.
  'saved_view.view': async (r) =>
    all(await r.at('read'), any(fact('shared', true), isCaller('owner', r))),
  'saved_view.edit': async (r) =>
    any(
      all(await r.at('manage'), fact('shared', true)),
      all(await r.at('read'), isCaller('owner', r)),
    ),
};

/** Who may know that something of this type exists. */
const VIEW: Record<string, ByProject> = {
  project: 'project.view',
  issue: 'issue.view',
  comment: 'comment.view',
  attachment: 'attachment.view',
  saved_view: 'saved_view.view',
};

const isByRole = (action: IssuesAction): action is keyof typeof BY_ROLE =>
  Object.hasOwn(BY_ROLE, action);

const ruleOf = async (action: IssuesAction, reach: Reach): Promise<Filter> =>
  isByRole(action) ? BY_ROLE[action](reach) : BY_PROJECT[action](reach);

/**
 * The engine, only to throw for a question that it couldn't answer, such as one without a fact that the action needs.
 * Its answers here are somebody's who is signed out, and aren't used.
 */
const engine = createAccess(
  accessFor(
    {
      platform: true,
      owner: null,
      actions: actions as ActionList,
      rules: rules as Rules,
      resources: [],
      grants: [],
    },
    { subject: { kind: 'anonymous' }, actors: [] },
    0,
  ),
);

/** Answers from the tracker's own tables, read again for each question: an open stream keeps these for a long time. */
export function ownPermissions(ctx: Pick<ServiceContext, 'db' | 'actor'>): Permissions {
  const { db, actor } = ctx;
  const isSystem = actor.kind === 'system';
  const signedOut = actor.kind === 'anonymous';
  const who: Who = { admin: !signedOut && isAdmin(ctx), id: signedOut ? null : actor.id };
  const refused: Outcome = signedOut ? 'unauthenticated' : 'forbidden';

  const inProject = (have: AccessLevel): Reach => ({
    ...who,
    at: async (need) => atLeast(have, need),
  });

  async function check(action: IssuesAction, q: Question = {}): Promise<Outcome> {
    if (isSystem) return 'ok';
    engine.check(action, q);
    if (isByRole(action)) return matches(BY_ROLE[action](who), q) ? 'ok' : refused;

    const project = await db.kysely
      .selectFrom('projects')
      .select(['id', 'visibility'])
      .where('id', '=', q.in!)
      .executeTakeFirst();
    if (!project) return 'not_found';
    const here = inProject(await projectLevel(ctx, db.kysely, project));
    if (matches(await BY_PROJECT[action](here), q)) return 'ok';
    const view = VIEW[action.split('.')[0]!]!;
    return matches(await BY_PROJECT[view](here), q) ? refused : 'not_found';
  }

  /** The caller's levels on all projects, each read once at most. */
  function everywhere(): Reach {
    const known = new Map<Level, Promise<'all' | string[]>>();
    const projectIds = (need: Level) => {
      const ids = known.get(need) ?? read(need);
      known.set(need, ids);
      return ids;
    };
    async function read(need: Level): Promise<'all' | string[]> {
      if (need === 'read') return readableProjectIds(ctx, db.kysely);
      if (need === 'write') return writableProjectIds(ctx, db.kysely);
      const writable = await projectIds('write');
      // Whoever can write everywhere is an admin, or inherits an admin's access, and manages everything.
      if (writable === 'all' || writable.length === 0) return writable;
      const projects = await db.kysely
        .selectFrom('projects')
        .select(['id', 'visibility'])
        .where('id', 'in', writable)
        .execute();
      const levels = await projectLevels(ctx, db.kysely, projects);
      return writable.filter((id) => atLeast(levels.get(id) ?? 'none', need));
    }
    return {
      ...who,
      async at(need) {
        const ids = await projectIds(need);
        return ids === 'all' || (ids.length > 0 && { in: ids });
      },
    };
  }

  const can = async (action: IssuesAction, q?: Question) => (await check(action, q)) === 'ok';

  async function filters<A extends IssuesAction>(
    actions: readonly A[],
  ): Promise<Record<A, Filter>> {
    const reach = everywhere();
    const answers = {} as Record<A, Filter>;
    for (const action of actions) {
      if (!isSystem) engine.filter(action);
      answers[action] = isSystem || (await ruleOf(action, reach));
    }
    return answers;
  }

  return {
    check,
    can,
    filter: async (action) => (await filters([action]))[action],
    filters,
    hint: can,
    async hints(actions, projectIds) {
      const hints = new Map(
        projectIds.map((id) => [id, new Set<ProjectAction>(isSystem ? actions : [])]),
      );
      if (isSystem || projectIds.length === 0) return hints;
      const projects = await db.kysely
        .selectFrom('projects')
        .select(['id', 'visibility'])
        .where('id', 'in', projectIds)
        .execute();
      for (const [id, have] of await projectLevels(ctx, db.kysely, projects))
        for (const action of actions)
          if (matches(await ruleOf(action, inProject(have)), { in: id }))
            hints.get(id)!.add(action);
      return hints;
    },
    goodUntil: async () => null,
  };
}

/**
 * Handles of the people and agents that an issue in the project can be assigned to, in order: those who can write there,
 * its editors and managers, and admins.
 */
export async function assignableUsers(
  ctx: Pick<ServiceContext, 'db'>,
  projectId: string,
): Promise<string[]> {
  const users = await ctx.db.kysely
    .selectFrom('users')
    .select('handle')
    .where('kind', '!=', 'system')
    .where('deactivated_at', 'is', null)
    .where((eb) => {
      const writers = eb
        .selectFrom('project_members')
        .select('user_id')
        .where('project_id', '=', projectId)
        .where('role', 'in', ['editor', 'manager']);
      return eb.or([
        eb('role', '=', 'admin'),
        eb('id', 'in', writers),
        // An agent inheriting the project access of an active admin or writer (ADR 0046).
        eb.and([
          eb('kind', '=', 'agent'),
          eb('inherits_owner_access', '=', true),
          eb(
            'owner_id',
            'in',
            eb
              .selectFrom('users as o')
              .select('o.id')
              .where('o.deactivated_at', 'is', null)
              .where((o) => o.or([o('o.role', '=', 'admin'), o('o.id', 'in', writers)])),
          ),
        ]),
      ]);
    })
    .orderBy('handle')
    .execute();
  return users.map((u) => u.handle);
}
