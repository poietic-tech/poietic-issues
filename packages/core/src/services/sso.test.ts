import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testDialect } from '@poietic-tech/issues-db/testing';
import { SYSTEM_ACTOR, withActor } from '../context.ts';
import { countQueries, createTestContext, type TestContext } from '../testing.ts';
import { createComment, listComments } from './comments.ts';
import { listEvents } from './events.ts';
import { createIssue, getIssue } from './issues.ts';
import { addMember, listMembers } from './members.ts';
import { createProject } from './projects.ts';
import { handleFromName, signInWithSso } from './sso.ts';
import { getUser, listUsers, toActor, updateUser } from './users.ts';

const ISS = 'https://auth.example.test';
let t: TestContext;
beforeAll(async () => {
  t = await createTestContext();
});
afterAll(() => t.destroy());

const sys = () => withActor(t.ctx, SYSTEM_ACTOR);
const opts = { adminRole: 'admin' };

describe('handleFromName', () => {
  it('slugifies names into valid handles', () => {
    expect(handleFromName('Ada Lovelace')).toBe('ada-lovelace');
    expect(handleFromName('  Zoë  Ünder_score ')).toBe('zoe-under_score');
    expect(handleFromName('李')).toBe('user');
    expect(handleFromName('x')).toBe('user');
    expect(handleFromName('Me')).toBe('user');
    expect(handleFromName('SYSTEM')).toBe('user');
    expect(handleFromName('a'.repeat(80))).toHaveLength(30);
  });
});

describe(`signInWithSso (${testDialect()})`, () => {
  it('creates an unknown non-admin identity as a pending member', async () => {
    const r = await signInWithSso(
      sys(),
      {
        issuer: ISS,
        subject: 'u1',
        name: 'Grace Hopper',
        role: 'user',
        groups: [],
        kind: 'human',
        owner: null,
      },
      opts,
    );
    expect(r.status).toBe('pending');
    expect(r.user).toMatchObject({
      handle: 'grace-hopper',
      name: 'Grace Hopper',
      role: 'member',
      kind: 'human',
    });
    expect(r.user.deactivatedAt).not.toBeNull();
  });

  it('creates an unknown admin-role identity as an active admin', async () => {
    const r = await signInWithSso(
      sys(),
      {
        issuer: ISS,
        subject: 'a1',
        name: 'Boss',
        role: 'admin',
        groups: [],
        kind: 'human',
        owner: null,
      },
      opts,
    );
    expect(r.status).toBe('active');
    expect(r.user).toMatchObject({ handle: 'boss', role: 'admin' });
    expect(r.user.deactivatedAt).toBeNull();
  });

  it('returns the same user for a known identity and never changes name or role', async () => {
    const first = await signInWithSso(
      sys(),
      {
        issuer: ISS,
        subject: 'k1',
        name: 'Kay',
        role: 'admin',
        groups: [],
        kind: 'human',
        owner: null,
      },
      opts,
    );
    const again = await signInWithSso(
      sys(),
      {
        issuer: ISS,
        subject: 'k1',
        name: 'Renamed',
        role: 'user',
        groups: [],
        kind: 'human',
        owner: null,
      },
      opts,
    );
    expect(again.user.id).toBe(first.user.id);
    expect(again.user).toMatchObject({ name: 'Kay', role: 'admin' });
    expect(again.status).toBe('active');
  });

  it('keeps an identity pending until an admin reactivates the user', async () => {
    const p = await signInWithSso(
      sys(),
      {
        issuer: ISS,
        subject: 'p1',
        name: 'Pat',
        role: 'user',
        groups: [],
        kind: 'human',
        owner: null,
      },
      opts,
    );
    expect(
      (
        await signInWithSso(
          sys(),
          {
            issuer: ISS,
            subject: 'p1',
            name: 'Pat',
            role: 'user',
            groups: [],
            kind: 'human',
            owner: null,
          },
          opts,
        )
      ).status,
    ).toBe('pending');
    await updateUser(t.ctx, p.user.id, { deactivated: false });
    expect(
      (
        await signInWithSso(
          sys(),
          {
            issuer: ISS,
            subject: 'p1',
            name: 'Pat',
            role: 'user',
            groups: [],
            kind: 'human',
            owner: null,
          },
          opts,
        )
      ).status,
    ).toBe('active');
  });

  it('suffixes handles that are taken, and separates issuers', async () => {
    // 'member' and 'admin' exist from createTestContext.
    const r = await signInWithSso(
      sys(),
      {
        issuer: ISS,
        subject: 'm1',
        name: 'Member',
        role: 'user',
        groups: [],
        kind: 'human',
        owner: null,
      },
      opts,
    );
    expect(r.user.handle).toBe('member-2');
    const other = await signInWithSso(
      sys(),
      {
        issuer: 'https://other.test',
        subject: 'm1',
        name: 'Member',
        role: 'user',
        groups: [],
        kind: 'human',
        owner: null,
      },
      opts,
    );
    expect(other.user.id).not.toBe(r.user.id);
    expect(other.user.handle).toBe('member-3');
  });

  it('creates a user named User from a whitespace-only name, never a reserved handle', async () => {
    const blank = await signInWithSso(
      sys(),
      {
        issuer: ISS,
        subject: 'blank',
        name: '   ',
        role: 'user',
        groups: [],
        kind: 'human',
        owner: null,
      },
      opts,
    );
    expect(blank.user.name).toBe('User');
    const me = await signInWithSso(
      sys(),
      {
        issuer: ISS,
        subject: 'me1',
        name: 'Me',
        role: 'user',
        groups: [],
        kind: 'human',
        owner: null,
      },
      opts,
    );
    expect(me.user.handle).not.toBe('me');
    expect(me.user.handle).toMatch(/^user(-\d+)?$/);
  });

  it('records a user.created event', async () => {
    const r = await signInWithSso(
      sys(),
      {
        issuer: ISS,
        subject: 'e1',
        name: 'Evie',
        role: 'user',
        groups: [],
        kind: 'human',
        owner: null,
      },
      opts,
    );
    const evs = await t.db.kysely
      .selectFrom('events')
      .select(['type', 'data'])
      .where('type', '=', 'user.created')
      .execute();
    expect(evs.some((e) => e.data.includes(r.user.id))).toBe(true);
  });

  describe('member group', () => {
    const withGroups = (subject: string, groups: string[], role = 'user') =>
      ({
        issuer: ISS,
        subject,
        name: `G ${subject}`,
        role,
        groups,
        kind: 'human',
        owner: null,
      }) as const;
    const crew = { adminRole: 'admin', memberGroup: 'crew' };

    it('creates a new human in the member group as an active member', async () => {
      const r = await signInWithSso(sys(), withGroups('g1', ['other', 'crew']), crew);
      expect(r.status).toBe('active');
      expect(r.user).toMatchObject({ role: 'member', deactivatedAt: null });
    });

    it('leaves humans outside the group, or with no group configured, pending', async () => {
      expect((await signInWithSso(sys(), withGroups('g2', ['other']), crew)).status).toBe(
        'pending',
      );
      expect((await signInWithSso(sys(), withGroups('g3', ['crew']), opts)).status).toBe('pending');
    });

    it('still makes an admin-role group member an admin', async () => {
      const r = await signInWithSso(sys(), withGroups('g4', ['crew'], 'admin'), crew);
      expect(r).toMatchObject({ status: 'active', user: { role: 'admin' } });
    });

    it('fixes access at creation: joining or leaving the group later changes nothing', async () => {
      expect((await signInWithSso(sys(), withGroups('g5', []), crew)).status).toBe('pending');
      expect((await signInWithSso(sys(), withGroups('g5', ['crew']), crew)).status).toBe('pending');
      expect((await signInWithSso(sys(), withGroups('g6', ['crew']), crew)).status).toBe('active');
      expect((await signInWithSso(sys(), withGroups('g6', []), crew)).status).toBe('active');
    });

    it('does not approve an agent through its own groups', async () => {
      await signInWithSso(sys(), withGroups('g7', []), opts); // a pending owner
      const r = await signInWithSso(
        sys(),
        { ...withGroups('g7-bot', ['crew']), kind: 'agent', owner: 'g7' },
        crew,
      );
      expect(r.status).toBe('pending');
    });
  });

  describe('agents', () => {
    const human = (subject: string, name: string, role = 'user') =>
      ({ issuer: ISS, subject, name, role, groups: [], kind: 'human', owner: null }) as const;
    const agent = (subject: string, owner: string, name = 'Helper', role = 'user') =>
      ({ issuer: ISS, subject, name, role, groups: [], kind: 'agent', owner }) as const;

    it('creates an agent of an active owner as an active member owned by that user', async () => {
      const owner = await signInWithSso(sys(), human('o1', 'Olive', 'admin'), opts);
      const r = await signInWithSso(sys(), agent('ag1', 'o1', 'Olive bot', 'admin'), opts);
      expect(r.status).toBe('active');
      expect(r.user).toMatchObject({
        kind: 'agent',
        role: 'member', // an agent's role claim never makes it an admin
        handle: 'olive-bot',
        ownerId: owner.user.id,
        deactivatedAt: null,
      });
      expect(owner.user.ownerId).toBeNull();
      const again = await signInWithSso(sys(), agent('ag1', 'o1'), opts);
      expect(again).toMatchObject({ status: 'active', user: { id: r.user.id } });
    });

    it('creates an agent of a pending owner as pending', async () => {
      const owner = await signInWithSso(sys(), human('o2', 'Pending Pat'), opts);
      expect(owner.status).toBe('pending');
      const r = await signInWithSso(sys(), agent('ag2', 'o2'), opts);
      expect(r.status).toBe('pending');
      expect(r.user.deactivatedAt).not.toBeNull();
      expect((await signInWithSso(sys(), agent('ag2', 'o2'), opts)).status).toBe('pending');
    });

    it('refuses an agent whose owner has never signed in, and creates nothing', async () => {
      await expect(signInWithSso(sys(), agent('ag3', 'nobody'), opts)).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
      const row = await t.db.kysely
        .selectFrom('user_identities')
        .select('user_id')
        .where('subject', '=', 'ag3')
        .executeTakeFirst();
      expect(row).toBeUndefined();
    });

    it('stops a known agent while its owner is deactivated', async () => {
      const owner = await signInWithSso(sys(), human('o4', 'Otto', 'admin'), opts);
      expect((await signInWithSso(sys(), agent('ag4', 'o4'), opts)).status).toBe('active');
      await updateUser(t.ctx, owner.user.id, { deactivated: true });
      expect((await signInWithSso(sys(), agent('ag4', 'o4'), opts)).status).toBe('owner_inactive');
      await updateUser(t.ctx, owner.user.id, { deactivated: false });
      expect((await signInWithSso(sys(), agent('ag4', 'o4'), opts)).status).toBe('active');
    });

    it("names the agent's owner wherever the agent appears", async () => {
      const owner = await signInWithSso(sys(), human('o5', 'Opal', 'admin'), opts);
      const bot = await signInWithSso(sys(), agent('ag5', 'o5', 'Opal bot'), opts);
      const ref = { id: owner.user.id, handle: 'opal' };
      expect(bot.user.owner).toEqual(ref);
      expect(owner.user.owner).toBeNull();

      await createProject(t.ctx, { key: 'OWN', name: 'Owners' });
      await addMember(t.ctx, 'OWN', { user: bot.user.id, role: 'editor' });
      const botCtx = withActor(t.ctx, toActor(bot.user));
      const issue = await createIssue(botCtx, 'OWN', { title: 'Hi', assignee: bot.user.id });
      await createComment(botCtx, issue.key, { body: 'On it' });

      const fetched = await getIssue(t.ctx, issue.key);
      expect(fetched.creator.owner).toEqual(ref);
      expect(fetched.assignee?.owner).toEqual(ref);
      const [comment] = await listComments(t.ctx, issue.key);
      expect(comment!.author.owner).toEqual(ref);
      const members = await listMembers(t.ctx, 'OWN');
      expect(members.find((m) => m.user.id === bot.user.id)!.user.owner).toEqual(ref);
      const events = (await listEvents(t.ctx, { issue: issue.id })).data;
      expect(events.find((e) => e.actorId === bot.user.id)!.actor!.owner).toEqual(ref);
      expect((await getUser(t.ctx, bot.user.id)).owner).toEqual(ref);
      const users = await listUsers(t.ctx);
      expect(users.find((u) => u.id === bot.user.id)!.owner).toEqual(ref);
      expect(users.find((u) => u.id === owner.user.id)!.owner).toBeNull();
    });
  });

  describe('system bots, which have no owner', () => {
    const bot = (subject: string, over: object = {}) =>
      ({
        issuer: ISS,
        subject,
        name: 'Sync',
        role: 'user',
        groups: [],
        kind: 'agent',
        owner: null,
        ...over,
      }) as const;

    it('creates a new one as an active agent without an owner', async () => {
      const r = await signInWithSso(sys(), bot('sb1', { handle: 'sync-bot' }), opts);
      expect(r.status).toBe('active');
      expect(r.user).toMatchObject({
        kind: 'agent',
        role: 'member',
        handle: 'sync-bot',
        ownerId: null,
        owner: null,
        deactivatedAt: null,
      });
      const again = await signInWithSso(sys(), bot('sb1', { handle: 'sync-bot' }), opts);
      expect(again).toEqual(r);
    });

    it('never makes one an admin, whatever its role and groups say', async () => {
      const r = await signInWithSso(sys(), bot('sb2', { role: 'admin', groups: ['crew'] }), {
        ...opts,
        memberGroup: 'crew',
      });
      expect(r).toMatchObject({ status: 'active', user: { role: 'member', kind: 'agent' } });
    });

    it('calls one without a name an agent', async () => {
      const r = await signInWithSso(sys(), bot('sb3', { name: ' ' }), opts);
      expect(r.user.name).toBe('Agent');
    });

    it('stops one that an admin deactivated', async () => {
      const { user } = await signInWithSso(sys(), bot('sb4'), opts);
      await updateUser(t.ctx, user.id, { deactivated: true });
      expect((await signInWithSso(sys(), bot('sb4'), opts)).status).toBe('pending');
    });

    it('looks up the owner that a token names if the row has none, at every sign-in', async () => {
      await signInWithSso(sys(), bot('sb6'), opts);
      await expect(
        signInWithSso(sys(), bot('sb6', { owner: 'sb6-owner' }), opts),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      const owner = await signInWithSso(
        sys(),
        { ...bot('sb6-owner', { name: 'Ola', role: 'admin' }), kind: 'human' },
        opts,
      );
      const owned = () => signInWithSso(sys(), bot('sb6', { owner: 'sb6-owner' }), opts);
      expect(await owned()).toMatchObject({ status: 'active', user: { ownerId: null } });
      await updateUser(t.ctx, owner.user.id, { deactivated: true });
      expect(await owned()).toMatchObject({ status: 'owner_inactive', user: { ownerId: null } });
      // A new handle changes nothing about that.
      const renamed = await signInWithSso(
        sys(),
        bot('sb6', { owner: 'sb6-owner', handle: 'sb-six' }),
        opts,
      );
      expect(renamed).toMatchObject({ status: 'owner_inactive', user: { handle: 'sb-six' } });
    });

    it('costs one more query for that bot alone', async () => {
      const person = {
        ...bot('sb7-owner', { name: 'Uma', role: 'admin' }),
        kind: 'human',
      } as const;
      const owned = bot('sb7-owned', { owner: 'sb7-owner' });
      const ownerless = bot('sb7');
      for (const identity of [person, owned, ownerless]) await signInWithSso(sys(), identity, opts);
      const queries = async (identity: Parameters<typeof signInWithSso>[1]) => {
        const counted = countQueries(t.db);
        await signInWithSso({ ...sys(), db: counted.db }, identity, opts);
        return counted.queries();
      };
      expect(await queries(person)).toBe(1);
      expect(await queries(owned)).toBe(1);
      expect(await queries(ownerless)).toBe(1);
      expect(await queries(bot('sb7', { owner: 'sb7-owner' }))).toBe(2);
    });

    it('leaves the row of one that is known here as it is, its owner too', async () => {
      const owner = await signInWithSso(
        sys(),
        { ...bot('sb5-owner', { name: 'Omar', role: 'admin' }), kind: 'human' },
        opts,
      );
      const before = await signInWithSso(sys(), bot('sb5', { owner: 'sb5-owner' }), opts);
      expect(before.user.ownerId).toBe(owner.user.id);
      const row = () =>
        t.db.kysely
          .selectFrom('users')
          .selectAll()
          .where('id', '=', before.user.id)
          .executeTakeFirstOrThrow();
      const was = await row();
      const now = await signInWithSso(sys(), bot('sb5', { name: 'Other', role: 'admin' }), opts);
      expect(now).toEqual(before);
      expect(await row()).toEqual(was);
      // Its owner here still counts, as before.
      await updateUser(t.ctx, owner.user.id, { deactivated: true });
      expect((await signInWithSso(sys(), bot('sb5'), opts)).status).toBe('owner_inactive');
    });
  });
});
