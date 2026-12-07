import { testDialect } from '@poietic-tech/issues-db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type AccessLevel,
  atLeast,
  projectLevel,
  projectLevels,
  readableProjectIds,
  writableProjectIds,
} from './access.ts';
import { type ServiceContext, withActor } from './context.ts';
import { createSession } from './services/auth.ts';
import { listEvents } from './services/events.ts';
import { createIssue, deleteIssue, getIssue, listIssues } from './services/issues.ts';
import { addMember } from './services/members.ts';
import { createProject, getProject, listProjects, updateProject } from './services/projects.ts';
import { issueInputJsonSchema } from './services/schema.ts';
import { createUser, createUserUnchecked, toActor, updateUser } from './services/users.ts';
import { listWebhooks } from './services/webhooks.ts';
import { createTestContext, grant, grantGroup, type TestContext } from './testing.ts';

type P = { id: string; key: string; visibility: 'public' | 'private' };

/** ADR 0046: an agent its owner (or an admin) opts in also gets its owner's project access, and only that. */
describe(`agents inheriting their owner's access (${testDialect()})`, () => {
  let t: TestContext;
  let boss: ServiceContext; // an admin owner
  let lead: ServiceContext; // a member owner
  let adminBot: ServiceContext; // boss's agent
  let leadBot: ServiceContext; // lead's agent
  let otherBot: ServiceContext; // lead's agent that is never opted in
  let projects: Record<'A' | 'B' | 'C' | 'D' | 'E', P>;
  const db = () => t.db.kysely;
  const level = (ctx: ServiceContext, p: P) => projectLevel(ctx, db(), p);

  /** A user created directly, as SSO would; agents get `owner`. */
  async function user(
    handle: string,
    opts: { role?: 'admin' | 'member'; owner?: ServiceContext } = {},
  ): Promise<ServiceContext> {
    const u = await createUserUnchecked(t.ctx, {
      handle,
      name: handle,
      kind: opts.owner ? 'agent' : 'human',
      role: opts.role ?? 'member',
    });
    if (opts.owner)
      await db()
        .updateTable('users')
        .set({ owner_id: opts.owner.actor.id })
        .where('id', '=', u.id)
        .execute();
    return withActor(t.ctx, toActor(u));
  }

  /** Every check of a project's level must agree with `projectLevel`. */
  async function expectConsistent(ctx: ServiceContext, expected: Record<string, AccessLevel>) {
    const all = Object.values(projects);
    const levels = await projectLevels(ctx, db(), all);
    const name = (p: P) => p.key.slice(1);
    const readable = await readableProjectIds(ctx, db());
    const writable = await writableProjectIds(ctx, db());
    for (const p of all) {
      const one = await level(ctx, p);
      expect(one, p.key).toBe(expected[name(p)]);
      expect(levels.get(p.id), p.key).toBe(one);
      expect(readable === 'all' || readable.includes(p.id), p.key).toBe(atLeast(one, 'read'));
      expect(writable === 'all' || writable.includes(p.id), p.key).toBe(atLeast(one, 'write'));
    }
    const listed = (await listProjects(ctx)).map((p) => [name(p), p.myAccess]);
    expect(Object.fromEntries(listed)).toEqual(
      Object.fromEntries(Object.entries(expected).filter(([, l]) => l !== 'none')),
    );
  }

  beforeAll(async () => {
    t = await createTestContext();
    const make = (key: string, visibility: 'public' | 'private' = 'private') =>
      createProject(t.ctx, { key: `P${key}`, name: key, visibility }) as Promise<P>;
    projects = {
      A: await make('A'),
      B: await make('B'),
      C: await make('C', 'public'),
      D: await make('D'),
      E: await make('E'),
    };
    boss = await user('boss', { role: 'admin' });
    lead = await user('lead');
    adminBot = await user('admin-bot', { owner: boss });
    leadBot = await user('lead-bot', { owner: lead });
    otherBot = await user('other-bot', { owner: lead });
  });
  afterAll(() => t.destroy());

  it('starts off: an agent of an admin gets only its own access', async () => {
    expect((await updateUser(t.ctx, 'admin-bot', {})).inheritsOwnerAccess).toBe(false);
    await expectConsistent(adminBot, { A: 'none', B: 'none', C: 'read', D: 'none', E: 'none' });
    await expect(getProject(adminBot, 'PA')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it("the agent can't opt itself in, even with an admin owner", async () => {
    await expect(updateUser(adminBot, 'me', { inheritsOwnerAccess: true })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await expect(
      updateUser(adminBot, 'admin-bot', { inheritsOwnerAccess: true }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    // Nor along with a profile edit it may make.
    await expect(
      updateUser(adminBot, 'me', { name: 'Bot', inheritsOwnerAccess: true }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    // Another user's agent, or another member, can't either.
    await expect(
      updateUser(lead, 'admin-bot', { inheritsOwnerAccess: true }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      updateUser(leadBot, 'admin-bot', { inheritsOwnerAccess: true }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await level(adminBot, projects.A)).toBe('none');
  });

  it('an owner can opt their agent in, recorded as user.updated', async () => {
    const updated = await updateUser(boss, 'admin-bot', { inheritsOwnerAccess: true });
    expect(updated.inheritsOwnerAccess).toBe(true);
    const events = (await listEvents(t.ctx, { types: ['user.updated'], limit: 1000 })).data;
    expect(events.at(-1)!.data).toMatchObject({
      user: { id: adminBot.actor.id, inheritsOwnerAccess: true },
      changes: { inheritsOwnerAccess: { from: false, to: true } },
    });
    // But the owner still can't edit the agent's profile.
    await expect(updateUser(lead, 'lead-bot', { name: 'Renamed' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });

  it("an agent of an admin owner reads, writes and manages every project it isn't a member of", async () => {
    await expectConsistent(adminBot, {
      A: 'manage',
      B: 'manage',
      C: 'manage',
      D: 'manage',
      E: 'manage',
    });
    expect(await readableProjectIds(adminBot, db())).toBe('all');
    expect(await writableProjectIds(adminBot, db())).toBe('all');
    expect((await getProject(adminBot, 'PA')).myAccess).toBe('manage');
    const issue = await createIssue(adminBot, 'PA', { title: 'by an inheriting agent' });
    expect((await getIssue(adminBot, issue.key)).title).toBe('by an inheriting agent');
    expect((await listIssues(adminBot, {})).data.map((i) => i.key)).toContain(issue.key);
    await updateProject(adminBot, 'PA', { description: 'managed by the agent' });
    await addMember(adminBot, 'PA', { user: 'lead', role: 'viewer' });
    // It can be assigned where it can write; an agent that doesn't inherit can't.
    const assignable = JSON.stringify(await issueInputJsonSchema(t.ctx, 'PA'));
    expect(assignable).toContain('"admin-bot"');
    expect(assignable).not.toContain('"other-bot"');
  });

  it("but never the owner's admin role", async () => {
    for (const attempt of [
      () => createUser(adminBot, { handle: 'made-by-bot', name: 'x' }),
      () => createProject(adminBot, { key: 'BOT', name: 'Bot' }),
      () => listWebhooks(adminBot),
      () => updateUser(adminBot, 'lead', { role: 'admin' }),
      () => updateProject(adminBot, 'PA', { archived: true }),
    ])
      await expect(attempt()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const issue = await createIssue(adminBot, 'PA', { title: 'not purged' });
    await expect(deleteIssue(adminBot, issue.key, { permanent: true })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });

  it("an agent of a member owner gets the higher of its own and its owner's level on each project", async () => {
    await updateUser(t.ctx, 'lead-bot', { inheritsOwnerAccess: true }); // an admin may too
    await t.db.kysely.deleteFrom('project_members').execute();
    // Its own: viewer on A, manager on D.
    await grant(t, 'PA', leadBot, 'viewer');
    await grant(t, 'PD', leadBot, 'manager');
    // Its owner's: editor on A, viewer on D, and manager on B through the `team` group of their latest session.
    await grant(t, 'PA', lead, 'editor');
    await grant(t, 'PD', lead, 'viewer');
    await grantGroup(t, 'PB', 'team', 'manager');
    await grantGroup(t, 'PE', 'old-team', 'editor');
    await createSession(t.ctx, lead.actor.id, 60_000, ['old-team']);
    await createSession(t.ctx, lead.actor.id, 60_000, ['team']);
    await expectConsistent(leadBot, { A: 'write', B: 'manage', C: 'read', D: 'manage', E: 'none' });
    // The owner, as an actor, sees the same through their own session's groups.
    await expectConsistent(withActor(lead, { ...lead.actor, groups: ['team'] }), {
      A: 'write',
      B: 'manage',
      C: 'read',
      D: 'read',
      E: 'none',
    });
    // An agent of the same owner that wasn't opted in: only its own.
    await expectConsistent(otherBot, { A: 'none', B: 'none', C: 'read', D: 'none', E: 'none' });
  });

  it("the agent's own groups still count, its owner's groups add to them", async () => {
    const withGroups = withActor(leadBot, { ...leadBot.actor, groups: ['old-team'] });
    await expectConsistent(withGroups, {
      A: 'write',
      B: 'manage',
      C: 'read',
      D: 'manage',
      E: 'write',
    });
  });

  it('opting out, or a deactivated owner, leaves only its own access', async () => {
    await updateUser(lead, 'lead-bot', { inheritsOwnerAccess: false });
    await expectConsistent(leadBot, { A: 'read', B: 'none', C: 'read', D: 'manage', E: 'none' });
    await updateUser(lead, 'lead-bot', { inheritsOwnerAccess: true });
    await updateUser(t.ctx, 'lead', { deactivated: true });
    await expectConsistent(leadBot, { A: 'read', B: 'none', C: 'read', D: 'manage', E: 'none' });
    await updateUser(t.ctx, 'lead', { deactivated: false });
    expect(await level(leadBot, projects.B)).toBe('manage');
  });

  it('only an agent with an owner can inherit', async () => {
    for (const handle of ['lead', 'boss', 'bot'])
      await expect(updateUser(t.ctx, handle, { inheritsOwnerAccess: true })).rejects.toMatchObject({
        code: 'VALIDATION_FAILED',
      });
    // Turning it off is always allowed, and changes nothing.
    expect(
      (await updateUser(t.ctx, 'bot', { inheritsOwnerAccess: false })).inheritsOwnerAccess,
    ).toBe(false);
    // A human can't set it on themselves either.
    await expect(updateUser(lead, 'me', { inheritsOwnerAccess: true })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });
});
