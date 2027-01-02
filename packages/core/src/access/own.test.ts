import { matches, type Question } from '@poietic-tech/access';
import { type Case, sharedCases } from '@poietic-tech/access/testing';
import { testDialect } from '@poietic-tech/issues-db/testing';
import { ISSUES_ACTIONS, type IssuesAction, PROJECT_ACTIONS } from '@poietic-tech/issues-schema';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type Actor,
  ANONYMOUS_ACTOR,
  createContext,
  type ServiceContext,
  SYSTEM_ACTOR,
  withActor,
} from '../context.ts';
import { createProject } from '../services/projects.ts';
import { createUserUnchecked, toActor, updateUser } from '../services/users.ts';
import {
  countQueries,
  createTestContext,
  grant,
  grantGroup,
  type TestContext,
} from '../testing.ts';
import actions from './actions.json' with { type: 'json' };
import { ownPermissions } from './own.ts';
import rules from './rules.json' with { type: 'json' };

/**
 * The cases that the engine is tested with, asked of today's rules. `app.manage_access` is new with authorize: the
 * tracker never asks it.
 */
const cases = sharedCases.filter(
  (c) => c.name.startsWith('tracker / ') && c.action !== 'app.manage_access',
);

/** Today these look at the caller's role before they look for the project, so they never say "not found". */
const ROLE_FIRST = ['project.archive', 'issue.purge', 'saved_view.delete_last_shared'];
const expectedToday = (c: Case) =>
  c.expect === 'not_found' && ROLE_FIRST.includes(c.action)
    ? c.caller.subject.kind === 'anonymous'
      ? 'unauthenticated'
      : 'forbidden'
    : c.expect;

describe(`today's rules answer the shared cases (${testDialect()})`, () => {
  let t: TestContext;
  const state = cases[0]!.state;

  /** Saves the cases' projects and grants in the tracker's own tables. */
  beforeAll(async () => {
    t = await createTestContext();
    const db = t.db.kysely;
    const now = t.ctx.clock.now().toISOString();
    const times = { created_at: now, updated_at: now };
    for (const c of cases) expect(c.state).toBe(state);
    for (const { id } of state.resources)
      await db
        .insertInto('projects')
        .values({
          id,
          key: id.toUpperCase(),
          name: id,
          description: '',
          visibility: 'private',
          next_issue_number: 1,
          ...times,
        })
        .execute();
    const people = new Set(
      cases.flatMap(({ caller: { subject } }) => (subject.kind === 'person' ? [subject.id] : [])),
    );
    for (const id of people)
      await db
        .insertInto('users')
        .values({ id, handle: id, name: id, kind: 'human', role: roleOf(id), ...times })
        .execute();
    for (const { to, role, on } of state.grants) {
      if (on === 'app') continue; // `roleOf`, and being signed in
      const project_id = on.id;
      const its = role.replace('project.', '') as 'viewer' | 'editor' | 'manager';
      if ('person' in to)
        await db
          .insertInto('project_members')
          .values({ project_id, user_id: to.person, role: its, ...times })
          .execute();
      else if ('group' in to)
        await db
          .insertInto('project_group_grants')
          .values({ project_id, group_slug: to.group, role: its, ...times })
          .execute();
      else if ('audience' in to && to.audience === 'anyone' && its === 'viewer')
        await db
          .updateTable('projects')
          .set({ visibility: 'public' })
          .where('id', '=', project_id)
          .execute();
      else throw new Error(`The tracker has no such grant: ${JSON.stringify(to)}`);
    }
  });
  afterAll(() => t.destroy());

  /** An admin in auth is one in the tracker, and so is whoever holds the app's own role. */
  function roleOf(id: string): Actor['role'] {
    const inAuth = cases.some(
      ({ caller: { subject } }) => subject.kind === 'person' && subject.id === id && subject.admin,
    );
    const here = state.grants.some(
      (g) => 'person' in g.to && g.to.person === id && g.role === 'app.administrator',
    );
    return inAuth || here ? 'admin' : 'member';
  }

  function permissionsOf({ caller: { subject } }: Case) {
    if (subject.kind !== 'person') return ownPermissions({ db: t.db, actor: ANONYMOUS_ACTOR });
    const { id, groups } = subject;
    const role = roleOf(id);
    return ownPermissions({
      db: t.db,
      actor: { id, handle: id, name: id, kind: 'human', role, groups },
    });
  }

  it.each(cases)('$name', async (c) =>
    expect(await permissionsOf(c).check(c.action as IssuesAction, c.question)).toBe(
      expectedToday(c),
    ),
  );

  it('a filter lets in exactly the rows that a check allows', async () => {
    const wrong: string[] = [];
    for (const c of cases.filter((one) => !one.action.startsWith('app.'))) {
      const filter = await permissionsOf(c).filter(c.action as IssuesAction);
      if (matches(filter, c.question!) !== (expectedToday(c) === 'ok')) wrong.push(c.name);
    }
    expect(wrong).toEqual([]);
  });

  it('actions.json and rules.json are the ones that the engine is tested with', () => {
    expect(actions).toEqual(state.actions);
    expect(rules).toEqual(state.rules);
  });

  it('every action has a name in the schema', () => {
    const listed = [
      ...actions.actions.map((a) => `app.${a}`),
      ...Object.entries(actions.resources).flatMap(([type, r]) =>
        r.actions.map((a) => `${type}.${a}`),
      ),
    ];
    expect([...ISSUES_ACTIONS].sort()).toEqual(listed.sort());
    expect([...PROJECT_ACTIONS].sort()).toEqual(
      listed.filter((action) => action.startsWith('project.')),
    );
  });
});

describe(`today's rules (${testDialect()})`, () => {
  let t: TestContext;
  let open: string;
  let hidden: string;

  const live = (id: string): Question => ({ in: id, deleted: false });
  const as = (actor: Actor) => withActor(t.ctx, actor).permissions;
  /** Takes back what these tests `grant` the member, and nobody else's membership. */
  const leave = () =>
    t.db.kysely
      .deleteFrom('project_members')
      .where('project_id', '=', hidden)
      .where('user_id', '=', t.member.actor.id)
      .execute();

  beforeAll(async () => {
    t = await createTestContext();
    open = (await createProject(t.ctx, { key: 'OPEN', name: 'Open', visibility: 'public' })).id;
    hidden = (await createProject(t.ctx, { key: 'HID', name: 'Hidden', visibility: 'private' })).id;
  });
  afterAll(() => t.destroy());

  /** A question that fits the action, about a live row in the hidden project that isn't the caller's. */
  function questionFor(action: IssuesAction): Question {
    const [type] = action.split('.');
    return {
      app: {},
      project: { in: hidden },
      issue: live(hidden),
      comment: { in: hidden, author: 'usr_x', removed: false, 'issue.deleted': false },
      attachment: {
        in: hidden,
        uploader: 'usr_x',
        on_removed_comment: false,
        'issue.deleted': false,
      },
      saved_view: { in: hidden, owner: 'usr_x', shared: false },
      person: { self: false },
    }[type!]!;
  }

  it('the system actor may do everything, and nothing is looked up for it', async () => {
    const db = new Proxy({} as ServiceContext['db'], {
      get: () => {
        throw new Error('asked the database');
      },
    });
    const system = ownPermissions({ db, actor: SYSTEM_ACTOR });
    for (const action of ISSUES_ACTIONS) {
      expect(await system.check(action, { in: 'prj_missing' }), action).toBe('ok');
      expect(await system.can(action), action).toBe(true);
      expect(await system.hint(action), action).toBe(true);
      expect(await system.filter(action), action).toBe(true);
    }
    expect(await system.hints(PROJECT_ACTIONS, ['prj_1'])).toEqual(
      new Map([['prj_1', new Set(PROJECT_ACTIONS)]]),
    );
  });

  it("a project that doesn't exist is not found, for an admin too", async () => {
    for (const actor of [t.ctx.actor, t.member.actor, ANONYMOUS_ACTOR])
      expect(await as(actor).check('issue.view', live('prj_missing'))).toBe('not_found');
    // But these look at the role first.
    expect(await t.ctx.permissions.check('project.archive', { in: 'prj_missing' })).toBe('ok');
    expect(await t.member.permissions.check('issue.purge', live('prj_missing'))).toBe('forbidden');
  });

  it("an admin's filters are true, but for saved views", async () => {
    const me = { person: 'owner', oneOf: [t.ctx.actor.id] };
    const shared = { fact: 'shared', is: true };
    for (const action of ISSUES_ACTIONS.filter((a) => !a.startsWith('app.')))
      expect(await t.ctx.permissions.filter(action), action).toEqual(
        action === 'saved_view.view' || action === 'saved_view.edit' ? { any: [shared, me] } : true,
      );
  });

  it('hints say of each project what a check says, from one reading', async () => {
    const ids = [open, hidden, 'prj_missing'];
    const group = { ...t.member.actor, groups: ['hinted'] };
    await grantGroup(t, hidden, 'hinted', 'manager');
    for (const actor of [t.ctx.actor, t.member.actor, group, ANONYMOUS_ACTOR]) {
      const { db, queries } = countQueries(t.db);
      const permissions = ownPermissions({ db, actor });
      const hints = await permissions.hints(PROJECT_ACTIONS, ids);
      // The projects, memberships and group grants, once each.
      expect(queries()).toBeLessThanOrEqual(3);
      expect([...hints.keys()]).toEqual(ids);
      for (const id of [open, hidden])
        for (const action of PROJECT_ACTIONS)
          expect(hints.get(id)!.has(action), `${actor.handle} ${action}`).toBe(
            (await permissions.check(action, { in: id })) === 'ok',
          );
      expect(hints.get('prj_missing')!.size).toBe(0);
    }
    expect((await t.ctx.permissions.hints(['project.view'], [])).size).toBe(0);
  });

  it('a filter has the same form as the one of the engine', async () => {
    const who = as({ ...t.member.actor, groups: ['form'] });
    await grantGroup(t, hidden, 'form', 'editor');
    const readable = expect.toSatisfy((ids: string[]) => ids.length === 2 && ids.includes(open));
    expect(await who.filter('issue.view')).toEqual({
      any: [{ all: [{ in: readable }, { fact: 'deleted', is: false }] }, { in: [hidden] }],
    });
    expect(await who.filter('comment.edit')).toEqual({
      all: [{ in: [hidden] }, { person: 'author', oneOf: [t.member.actor.id] }],
    });
    expect(await who.filter('project.share')).toBe(false);
  });

  it('a filter for somebody signed out names no person', async () => {
    const anonymous = as(ANONYMOUS_ACTOR);
    expect(await anonymous.filter('saved_view.view')).toEqual({
      all: [{ in: [open] }, { fact: 'shared', is: true }],
    });
    for (const action of ISSUES_ACTIONS.filter((a) => !a.startsWith('app.')))
      expect(JSON.stringify(await anonymous.filter(action)), action).not.toContain('person');
  });

  it('a question that leaves something out is a mistake, never an answer', async () => {
    const { permissions } = t.ctx;
    await expect(permissions.check('issue.view', { in: open })).rejects.toThrow('deleted');
    await expect(permissions.check('project.view')).rejects.toThrow('needs `in`');
    await expect(
      permissions.check('comment.view', { in: open, author: null, removed: false }),
    ).rejects.toThrow('issue.deleted');
    await expect(permissions.filter('app.see_people')).rejects.toThrow('no rows');
  });

  it('asks the database each time', async () => {
    const { permissions } = t.member;
    expect(await permissions.can('project.view', { in: hidden })).toBe(false);
    await grant(t, hidden, t.member, 'viewer');
    expect(await permissions.can('project.view', { in: hidden })).toBe(true);
    expect(matches(await permissions.filter('issue.view'), live(hidden))).toBe(true);
    await leave();
    expect(await permissions.can('project.view', { in: hidden })).toBe(false);
    expect(matches(await permissions.filter('issue.view'), live(hidden))).toBe(false);
  });

  it('another actor never keeps the permissions of the one before', async () => {
    expect(await t.ctx.permissions.can('app.manage_users')).toBe(true);
    expect(await as(t.member.actor).can('app.manage_users')).toBe(false);
    expect(await createContext(t.db, ANONYMOUS_ACTOR).permissions.check('app.see_people')).toBe(
      'unauthenticated',
    );
  });

  it("an agent that inherits an admin's access gets projects, and nothing of the role", async () => {
    const user = await createUserUnchecked(t.ctx, { handle: 'heir', name: 'Heir', kind: 'agent' });
    await t.db.kysely
      .updateTable('users')
      .set({ owner_id: t.admin.id })
      .where('id', '=', user.id)
      .execute();
    const heir = as(toActor(user));
    expect(await heir.check('project.share', { in: hidden })).toBe('not_found');
    await updateUser(t.ctx, 'heir', { inheritsOwnerAccess: true });

    const refused = async () => {
      const no: string[] = [];
      for (const action of ISSUES_ACTIONS) {
        const outcome = await heir.check(action, questionFor(action));
        if (outcome !== 'ok') no.push(`${action}: ${outcome}`);
        if (!action.startsWith('app.'))
          expect(matches(await heir.filter(action), questionFor(action)), action).toBe(
            outcome === 'ok',
          );
      }
      return no;
    };
    expect(await refused()).toEqual([
      'app.create_project: forbidden',
      'app.manage_users: forbidden',
      'app.manage_webhooks: forbidden',
      'project.archive: forbidden',
      'issue.purge: forbidden',
      'saved_view.view: not_found',
      'saved_view.edit: not_found',
      'saved_view.delete_last_shared: forbidden',
      'person.edit: forbidden',
      'person.see_email: forbidden',
    ]);
    // What its owner wrote isn't its own, where it only has its owner's `write`.
    await t.db.kysely
      .updateTable('users')
      .set({ owner_id: t.member.actor.id })
      .where('id', '=', user.id)
      .execute();
    await grant(t, hidden, t.member, 'editor');
    const comment = { in: hidden, removed: false, 'issue.deleted': false };
    expect(await heir.check('comment.edit', { ...comment, author: t.member.actor.id })).toBe(
      'forbidden',
    );
    expect(await heir.check('comment.edit', { ...comment, author: user.id })).toBe('ok');
    await leave();
  });
});
