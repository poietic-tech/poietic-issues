import { AUD_PUBLIC, type DelegatedClaims, type RequestCaller } from '@poietic-tech/auth';
import { updateUser } from '@poietic-tech/issues-core';
import { createTestContext, type TestContext } from '@poietic-tech/issues-core/testing';
import { testDialect } from '@poietic-tech/issues-db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app.ts';
import { API_PREFIX, type SsoOptions } from './env.ts';
import { createLogger } from './logger.ts';
import { callerOfSession } from './request-caller.ts';
import { createSsoVerifier } from './sso/verifier.ts';

/*
 * Who a request is from, with really signed tokens: a key pair made here, the tracker's own verifier, and a fake
 * fetch for the issuer's keys.
 */

const BASE = 'http://tracker.test';
const ISS = 'https://auth.example.test';
const APP_AUDIENCE = 'poietic:app:issues';
const now = () => Math.floor(Date.now() / 1000);

let t: TestContext;
beforeAll(async () => {
  t = await createTestContext();
});
afterAll(() => t.destroy());

const b64url = (value: ArrayBuffer | string) =>
  Buffer.from(typeof value === 'string' ? value : new Uint8Array(value)).toString('base64url');

let issuers = 0;
/** An auth server with a key of its own, at an address of its own: the library keeps keys by their address. */
async function issuer() {
  const { privateKey, publicKey } = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  );
  const jwk = { ...(await crypto.subtle.exportKey('jwk', publicKey)), kid: 'k1' };
  const jwksUrl = `${ISS}/${++issuers}/jwks.json`;
  const server = { down: false };
  return {
    jwksUrl,
    server,
    fetchImpl: (async (url: string) => {
      expect(url).toBe(jwksUrl);
      if (server.down) throw new Error('issuer down');
      return Response.json({ keys: [jwk] });
    }) as typeof fetch,
    async sign(claims: object): Promise<string> {
      const input = `${b64url(JSON.stringify({ alg: 'ES256', kid: 'k1' }))}.${b64url(JSON.stringify(claims))}`;
      const signature = await crypto.subtle.sign(
        { name: 'ECDSA', hash: 'SHA-256' },
        privateKey,
        new TextEncoder().encode(input),
      );
      return `${input}.${b64url(signature)}`;
    },
  };
}

const common = () => ({ iss: ISS, sid: 'ses_1', iat: now() - 10, exp: now() + 600 });

/** Today's identity token of a person. */
const person = (sub: string, over: object = {}) => ({
  ...common(),
  aud: AUD_PUBLIC,
  sub,
  name: `Person ${sub}`,
  role: 'user',
  groups: [],
  kind: 'human',
  owner: null,
  ...over,
});
/** Today's identity token of an agent. */
const todaysAgent = (sub: string, owner: string, over: object = {}) =>
  person(sub, { name: `Agent ${sub}`, kind: 'agent', owner, ...over });
/** A token for the tracker: an agent, for its owner. */
const delegated = (agent: string, owner: string, over: object = {}, act: object = {}) => ({
  ...common(),
  aud: APP_AUDIENCE,
  sub: owner,
  kind: 'human',
  role: 'admin',
  groups: ['owners-group'],
  name: `Person ${owner}`,
  handle: `h-${owner}`,
  act: {
    sub: agent,
    kind: 'agent',
    name: `Agent ${agent}`,
    handle: `h-${agent}`,
    groups: ['agents-group'],
    ...act,
  },
  ...over,
});
/** A token for the tracker: a system bot, as itself. */
const systemBot = (sub: string, over: object = {}) => ({
  ...delegated(sub, sub, {}, { kind: 'bot' }),
  kind: 'bot',
  name: `Agent ${sub}`,
  handle: `h-${sub}`,
  ...over,
});
/** A token for the tracker: another app, for nobody. */
const service = (over: object = {}) => ({
  ...common(),
  aud: APP_AUDIENCE,
  sub: 'svc_newsroom',
  kind: 'service',
  slug: 'newsroom',
  name: 'Newsroom',
  ...over,
});

interface Probed {
  actor: { id: string; handle: string; kind: string; role: string; groups: string[] };
  caller: RequestCaller | null | 'unknown' | 'system';
  via: string | null;
  expiresAt: string | null;
  asksAgain: boolean;
}

/** A tracker that trusts one issuer, and a route that says who it thinks is calling. */
async function tracker(
  opts: { audience?: string; sso?: Partial<SsoOptions>; lines?: string[] } = {},
) {
  const auth = await issuer();
  const audience = opts.audience ?? AUD_PUBLIC;
  const app = createApp({
    db: t.db,
    auth: {
      mode: 'standard',
      allowDevLogin: true,
      sso: {
        name: 'Example',
        cookie: 'example_session',
        issuer: ISS,
        loginUrl: `${ISS}/login`,
        adminRole: 'admin',
        verifier: createSsoVerifier({
          jwksUrl: auth.jwksUrl,
          issuer: ISS,
          audience,
          fetchImpl: auth.fetchImpl,
        }),
        ...opts.sso,
      },
    },
    ...(opts.lines && {
      logger: createLogger({ level: 'debug', sink: (_level, line) => void opts.lines!.push(line) }),
    }),
    extensions: [
      (api) => {
        api.get('/probe', (c) =>
          c.json({
            actor: c.get('ctx').actor,
            caller: c.get('ctx').caller,
            via: c.get('authVia'),
            expiresAt: c.get('credentialExpiresAt'),
            asksAgain: c.get('credentialStillLive') !== null,
          }),
        );
      },
    ],
  });
  const get = (path: string, headers: Record<string, string>) =>
    app.request(`${BASE}${API_PREFIX}${path}`, { headers });
  const probeAs = async (headers: Record<string, string>) => {
    const res = await get('/probe', headers);
    expect(res.status).toBe(200);
    return (await res.json()) as Probed;
  };
  return {
    ...auth,
    app,
    get,
    probeAs,
    /** The answer to a signed token in the Authorization header. */
    bearer: async (claims: object, path = '/probe') =>
      get(path, { authorization: `Bearer ${await auth.sign(claims)}` }),
    probe: async (claims: object) =>
      probeAs({ authorization: `Bearer ${await auth.sign(claims)}` }),
    /** Signs a person in through the browser; gives the tracker's own cookie. */
    signIn: async (claims: object, cookie = '') => {
      const res = await app.request(`${BASE}${API_PREFIX}/auth/sso`, {
        method: 'POST',
        headers: {
          origin: BASE,
          cookie: `example_session=${await auth.sign({ aud: audience, ...claims })}; ${cookie}`,
        },
      });
      return { res, cookie: res.headers.get('set-cookie')?.split(';')[0] ?? '' };
    },
  };
}
const admin = (sub: string, over: object = {}) => person(sub, { role: 'admin', ...over });
const code = async (res: Response) => ((await res.json()) as { code: string }).code;
const userOf = (subject: string) =>
  t.db.kysely
    .selectFrom('user_identities')
    .innerJoin('users', 'users.id', 'user_identities.user_id')
    .selectAll('users')
    .where('user_identities.subject', '=', subject)
    .executeTakeFirst();

describe(`who is calling (${testDialect()})`, () => {
  describe('a token for the app', () => {
    it('takes one from an agent: the agent is the author, its owner has signed in', async () => {
      const tr = await tracker();
      await tr.signIn(admin('own1'));
      const claims = delegated('ag1', 'own1');
      const { actor, caller, via, expiresAt } = await tr.probe(claims);
      const row = (await userOf('ag1'))!;
      expect(actor).toMatchObject({ id: row.id, handle: 'h-ag1', kind: 'agent', role: 'member' });
      expect(row).toMatchObject({
        kind: 'agent',
        role: 'member',
        owner_id: (await userOf('own1'))!.id,
        deactivated_at: null,
      });
      expect(caller).toEqual({ type: 'delegated', claims });
      expect(via).toBe('identity');
      expect(expiresAt).toBe(new Date(claims.exp * 1000).toISOString());
    });

    it("gives the access of the actor's own groups while the tracker decides", async () => {
      const tr = await tracker();
      await tr.signIn(admin('own2'));
      expect((await tr.probe(delegated('ag2', 'own2'))).actor.groups).toEqual(['agents-group']);
    });

    it('is the same user as with its token of today', async () => {
      const tr = await tracker();
      await tr.signIn(admin('own3'));
      const before = await tr.probe(todaysAgent('ag3', 'own3', { handle: 'h-ag3' }));
      const after = await tr.probe(delegated('ag3', 'own3'));
      expect(after.actor.id).toBe(before.actor.id);
    });

    it("takes one from somebody's bot, whose owner is the one it acts for", async () => {
      const tr = await tracker();
      await tr.signIn(admin('own4'));
      await tr.probe(delegated('bot4', 'own4', {}, { kind: 'bot' }));
      expect(await userOf('bot4')).toMatchObject({
        kind: 'agent',
        owner_id: (await userOf('own4'))!.id,
      });
    });

    it('takes one from a system bot that has no owner, and never as an admin', async () => {
      const tr = await tracker();
      const claims = systemBot('sys1', { role: 'admin' });
      const { actor, caller } = await tr.probe(claims);
      expect(actor).toMatchObject({ handle: 'h-sys1', kind: 'agent', role: 'member' });
      expect(actor.groups).toEqual(['agents-group']);
      expect(caller).toEqual({ type: 'delegated', claims });
      expect(await userOf('sys1')).toMatchObject({
        kind: 'agent',
        role: 'member',
        owner_id: null,
        deactivated_at: null,
      });
    });

    it('leaves the owner of a system bot that was an agent here', async () => {
      const tr = await tracker();
      await tr.signIn(admin('own5'));
      await tr.probe(todaysAgent('sys5', 'own5', { handle: 'h-sys5' }));
      const before = await userOf('sys5');
      expect((await tr.probe(systemBot('sys5'))).actor.id).toBe(before!.id);
      expect(await userOf('sys5')).toEqual(before);
    });

    describe.each([
      [
        'a token for the app',
        (bot: string, owner: string) => delegated(bot, owner, {}, { kind: 'bot' }),
      ],
      [
        "today's token",
        (bot: string, owner: string) => todaysAgent(bot, owner, { handle: `h-${bot}` }),
      ],
    ])('a bot without an owner here, when %s names one', (label, tokenFor) => {
      const named = (id: string) => `${id}-${label === "today's token" ? 'todays' : 'app'}`;

      it('is taken while that owner is active, and refused while they are deactivated', async () => {
        const tr = await tracker();
        const [bot, owner] = [named('r20-bot1'), named('r20-own1')];
        await tr.signIn(admin(owner));
        await tr.probe(systemBot(bot));
        const before = (await userOf(bot))!;
        expect(before.owner_id).toBeNull();
        const claims = tokenFor(bot, owner);
        expect((await tr.probe(claims)).actor.id).toBe(before.id);

        const { id } = (await userOf(owner))!;
        await updateUser(t.ctx, id, { deactivated: true });
        const res = await tr.bearer(claims);
        expect(res.status).toBe(403);
        expect(await code(res)).toBe('PENDING_APPROVAL');
        // As itself it has no owner to answer for it, and its row never got one.
        await tr.probe(systemBot(bot));
        expect(await userOf(bot)).toEqual(before);
        await updateUser(t.ctx, id, { deactivated: false });
        expect((await tr.bearer(claims)).status).toBe(200);
      });

      it('is refused if that owner has never signed in', async () => {
        const tr = await tracker();
        const [bot, owner] = [named('r20-bot2'), named('r20-stranger')];
        await tr.probe(systemBot(bot));
        const before = await userOf(bot);
        const res = await tr.bearer(tokenFor(bot, owner));
        expect(res.status).toBe(403);
        expect(await res.json()).toMatchObject({
          code: 'FORBIDDEN',
          detail: expect.stringContaining('owner has never signed in here'),
        });
        expect(await userOf(bot)).toEqual(before);
        expect(await userOf(owner)).toBeUndefined();
      });
    });

    it('refuses an agent whose owner has never signed in, and creates nobody', async () => {
      const tr = await tracker();
      const res = await tr.bearer(delegated('ag6', 'stranger'));
      expect(res.status).toBe(403);
      expect(await code(res)).toBe('FORBIDDEN');
      expect(await userOf('ag6')).toBeUndefined();
      expect(await userOf('stranger')).toBeUndefined();
    });

    it('is waiting for approval while its owner is', async () => {
      const tr = await tracker();
      await tr.signIn(person('own7'));
      const waiting = await tr.bearer(delegated('ag7', 'own7'));
      expect(waiting.status).toBe(403);
      expect(await code(waiting)).toBe('PENDING_APPROVAL');
    });

    it.each([
      ['a scope', { scope: 'issues:read' }, {}],
      ['somebody who asked', { requester: 'auth-alice' }, {}],
      ['somebody signed out who asked', { requester: 'anonymous' }, {}],
      ['a bot that started the run', {}, { act: { sub: 'starter', kind: 'bot' } }],
    ])('refuses one that carries %s, and creates nobody', async (label, over, act) => {
      const tr = await tracker();
      await tr.signIn(admin('own8'));
      const agent = `limited ${label}`;
      const claims = delegated(agent, 'own8', over, { handle: undefined, ...act });
      const res = await tr.bearer(claims);
      expect(res.status).toBe(403);
      expect(await code(res)).toBe('FORBIDDEN');
      expect(await userOf(agent)).toBeUndefined();
      // Nor for an agent that the tracker knows and lets in without the limit.
      await tr.probe(delegated(agent, 'own8', {}, { handle: undefined }));
      expect((await tr.bearer(claims)).status).toBe(403);
    });

    it('refuses a limited system bot too', async () => {
      const tr = await tracker();
      await tr.probe(systemBot('sys8'));
      const res = await tr.bearer(systemBot('sys8', { requester: 'auth-alice' }));
      expect(res.status).toBe(403);
      expect(await code(res)).toBe('FORBIDDEN');
    });

    it('refuses a limit without a text: 401 from the library, 403 if the library lets it through', async () => {
      const tr = await tracker();
      await tr.signIn(admin('own9'));
      for (const over of [{ scope: '' }, { requester: '' }]) {
        const claims = delegated('ag9', 'own9', over);
        expect((await tr.bearer(claims)).status).toBe(401);
        const lax = await tracker({
          sso: {
            verifier: {
              verify: async () => null,
              callerOf: async () => ({
                type: 'delegated',
                claims: claims as unknown as DelegatedClaims,
              }),
            },
          },
        });
        const res = await lax.get('/probe', { authorization: 'Bearer any' });
        expect(res.status).toBe(403);
        expect(await code(res)).toBe('FORBIDDEN');
      }
      expect(await userOf('ag9')).toBeUndefined();
    });

    it('takes none for another app, none from a service, and no expired one', async () => {
      const tr = await tracker();
      await tr.signIn(admin('own10'));
      for (const claims of [
        delegated('ag10', 'own10', { aud: 'poietic:app:newsroom' }),
        delegated('ag10', 'own10', { iss: 'https://evil.test' }),
        delegated('ag10', 'own10', { exp: now() - 1 }),
        delegated('ag10', 'own10', { act: undefined }),
        systemBot('ag10', { aud: 'poietic:app:newsroom' }),
        service(),
        service({ aud: 'poietic:app:newsroom' }),
      ]) {
        const res = await tr.bearer(claims);
        expect(res.status).toBe(401);
        expect(await code(res)).toBe('UNAUTHENTICATED');
      }
      // The key isn't the issuer's.
      const forged = await (await issuer()).sign(delegated('ag10', 'own10'));
      expect((await tr.get('/probe', { authorization: `Bearer ${forged}` })).status).toBe(401);
      expect(await userOf('ag10')).toBeUndefined();
      expect(await userOf('svc_newsroom')).toBeUndefined();
    });

    it('asks whether the session is live, on every request and again in a stream', async () => {
      const asked: string[] = [];
      let live = true;
      const tr = await tracker({
        sso: {
          liveness: {
            isLive: async (token) => {
              asked.push(token);
              return live;
            },
          },
        },
      });
      await tr.signIn(admin('own11'));
      asked.length = 0;
      const token = await tr.sign(delegated('ag11', 'own11'));
      const headers = { authorization: `Bearer ${token}` };
      expect((await tr.probeAs(headers)).asksAgain).toBe(true);
      live = false;
      const res = await tr.get('/probe', headers);
      expect(res.status).toBe(401);
      expect(await code(res)).toBe('UNAUTHENTICATED');
      expect(asked).toEqual([token, token]);
    });

    it('answers 503 while nobody can say whether the session is live', async () => {
      const tr = await tracker({
        sso: { liveness: { isLive: async () => Promise.reject(new Error('unreachable')) } },
      });
      expect((await tr.bearer(systemBot('sys11'))).status).toBe(503);
    });

    it("answers 503 if the issuer's keys can't be fetched", async () => {
      const tr = await tracker();
      tr.server.down = true;
      for (const claims of [systemBot('sys12'), admin('own12')]) {
        const res = await tr.bearer(claims);
        expect(res.status).toBe(503);
        expect(await code(res)).toBe('UNAVAILABLE');
      }
    });
  });

  describe("today's tokens", () => {
    it('still take an agent, with the library saying who it is', async () => {
      const tr = await tracker();
      await tr.signIn(admin('old1'));
      const claims = todaysAgent('old-ag1', 'old1', { handle: 'h-old-ag1', groups: ['crew'] });
      const { actor, caller } = await tr.probe(claims);
      expect(actor).toMatchObject({ handle: 'h-old-ag1', kind: 'agent', groups: ['crew'] });
      expect(caller).toEqual({
        type: 'todays-agent',
        visitor: {
          id: 'old-ag1',
          name: 'Agent old-ag1',
          handle: 'h-old-ag1',
          role: 'user',
          groups: ['crew'],
          kind: 'agent',
          owner: 'old1',
          sessionId: 'ses_1',
          expiresAt: claims.exp,
          authenticatedAt: null,
        },
      });
    });

    it('still take a person', async () => {
      const tr = await tracker();
      const { actor, caller, via } = await tr.probe(admin('old2'));
      expect(actor).toMatchObject({ kind: 'human', role: 'admin' });
      expect(caller).toMatchObject({ type: 'person', visitor: { id: 'old2', role: 'admin' } });
      expect(via).toBe('identity');
    });

    it("with another audience than auth's own, only that one is taken, next to the app's", async () => {
      const tr = await tracker({ audience: 'stack:public' });
      await tr.signIn(admin('aud1', { aud: 'stack:public' }));
      const mine = { aud: 'stack:public' };
      expect((await tr.probe(admin('aud1', mine))).caller).toMatchObject({
        type: 'person',
        visitor: { id: 'aud1' },
      });
      expect((await tr.probe(todaysAgent('aud-ag1', 'aud1', mine))).caller).toMatchObject({
        type: 'todays-agent',
        visitor: { id: 'aud-ag1', owner: 'aud1' },
      });
      expect((await tr.probe(delegated('aud-ag1', 'aud1'))).caller).toMatchObject({
        type: 'delegated',
      });
      expect((await tr.bearer(admin('aud1'))).status).toBe(401);
      expect((await tr.bearer(todaysAgent('aud-ag1', 'aud1'))).status).toBe(401);
      expect((await tr.bearer(service())).status).toBe(401);
    });
  });

  describe('nobody', () => {
    it("never reads auth's session cookie as a caller", async () => {
      const tr = await tracker();
      await tr.signIn(admin('ck1'));
      for (const claims of [admin('ck1'), todaysAgent('ck-ag1', 'ck1'), delegated('ck-ag1', 'ck1')])
        for (const name of ['example_session', '__Secure-poietic-session']) {
          const cookie = `${name}=${await tr.sign(claims)}`;
          const { actor, caller, via } = await tr.probeAs({ cookie });
          expect([actor.kind, caller, via]).toEqual(['anonymous', null, null]);
        }
      expect(await userOf('ck-ag1')).toBeUndefined();
    });

    it("trades no token for the app in auth's cookie for a session", async () => {
      const tr = await tracker();
      await tr.signIn(admin('ck2'));
      for (const claims of [delegated('ck-ag2', 'ck2'), systemBot('ck-sys2')]) {
        const { res, cookie } = await tr.signIn(claims);
        expect(res.status).toBe(401);
        expect(cookie).toBe('');
      }
    });

    it.each(['Bearer', 'Bearer ', 'Bearer a b', 'Basic YTpi', 'Bearer not-a-token', 'nonsense'])(
      'refuses the header "%s", whatever cookies come with it',
      async (authorization) => {
        const tr = await tracker();
        const { cookie } = await tr.signIn(admin('ck3'));
        const theirs = await tr.sign(admin('ck3'));
        const res = await tr.get('/probe', {
          authorization,
          cookie: `${cookie}; example_session=${theirs}; __Secure-poietic-session=${theirs}`,
        });
        expect(res.status).toBe(401);
        expect(await code(res)).toBe('UNAUTHENTICATED');
      },
    );

    it('the verifier itself reads no cookie, with another header or none', async () => {
      const auth = await issuer();
      for (const audience of [AUD_PUBLIC, 'stack:public']) {
        const verifier = createSsoVerifier({ ...auth, issuer: ISS, audience });
        const token = await auth.sign(admin('ck4', { aud: audience }));
        const request = (headers: Record<string, string>) =>
          verifier.callerOf(
            new Request(BASE, {
              headers: { cookie: `__Secure-poietic-session=${token}`, ...headers },
            }),
          );
        expect(await request({})).toBeNull();
        expect(await request({ authorization: 'Basic YTpi' })).toBeNull();
        expect(await request({ authorization: 'Bearer' })).toBeNull();
        expect(await request({ authorization: `Bearer ${token}` })).toMatchObject({
          type: 'person',
        });
      }
    });

    it('is the caller without credentials, and with a session that has ended', async () => {
      const tr = await tracker();
      for (const headers of [{}, { cookie: 'poietic_issues_session=gone' }]) {
        const { actor, caller } = await tr.probeAs(headers as Record<string, string>);
        expect([actor.kind, caller]).toEqual(['anonymous', null]);
      }
    });

    it('keeps PENDING_APPROVAL for somebody who waits for approval, and sends them as signed out', async () => {
      const tr = await tracker();
      const waiting = await tr.signIn(person('wait1'));
      expect(waiting.res.status).toBe(403);
      expect(await code(waiting.res)).toBe('PENDING_APPROVAL');
      expect(waiting.cookie).toBe('');
      expect(await code(await tr.bearer(person('wait1')))).toBe('PENDING_APPROVAL');

      // Approved, signed in, and waiting again.
      const { id } = (await userOf('wait1'))!;
      await updateUser(t.ctx, id, { deactivated: false });
      const { cookie } = await tr.signIn(person('wait1'));
      expect((await tr.probeAs({ cookie })).caller).toMatchObject({ type: 'person' });
      await updateUser(t.ctx, id, { deactivated: true });
      const { actor, caller } = await tr.probeAs({ cookie });
      expect([actor.kind, caller]).toEqual(['anonymous', null]);
    });
  });

  describe('a session', () => {
    it("made now knows auth's role, not the tracker's", async () => {
      const tr = await tracker();
      await tr.signIn(admin('se1')); // an admin here for good
      const signedInAt = now() - 300;
      const claims = person('se1', {
        role: 'user',
        groups: ['team'],
        sid: 'ses_9',
        auth_time: signedInAt,
      });
      const { cookie } = await tr.signIn(claims);
      const { actor, caller, via } = await tr.probeAs({ cookie });
      expect(actor).toMatchObject({ role: 'admin', groups: ['team'] });
      expect(via).toBe('session');
      expect(caller).toEqual({
        type: 'person',
        visitor: {
          id: 'se1',
          name: 'Person se1',
          role: 'user',
          groups: ['team'],
          kind: 'human',
          owner: null,
          sessionId: 'ses_9',
          expiresAt: claims.exp,
          authenticatedAt: signedInAt,
        },
      });
    });

    it('takes what the newer token says when it is renewed', async () => {
      const tr = await tracker();
      const first = await tr.signIn(admin('se2', { sid: 'ses_a', auth_time: now() - 900 }));
      const renewed = person('se2', { sid: 'ses_b', groups: ['new'], exp: now() + 900 });
      const second = await tr.signIn(renewed, first.cookie);
      expect((await tr.probeAs({ cookie: first.cookie })).caller).toBeNull();
      expect((await tr.probeAs({ cookie: second.cookie })).caller).toMatchObject({
        visitor: {
          role: 'user',
          groups: ['new'],
          sessionId: 'ses_b',
          expiresAt: renewed.exp,
          authenticatedAt: null,
        },
      });
    });

    it('from before the migration is an unknown caller, and still works', async () => {
      const tr = await tracker();
      const { cookie } = await tr.signIn(admin('se3'));
      await t.db.kysely
        .updateTable('sessions')
        .set({ auth_role: null, auth_session_id: null, auth_expires_at: null, auth_time: null })
        .where('user_id', '=', (await userOf('se3'))!.id)
        .execute();
      const { actor, caller } = await tr.probeAs({ cookie });
      expect(caller).toBe('unknown');
      expect(actor).toMatchObject({ kind: 'human', role: 'admin' });
      expect(await (await tr.get('/me', { cookie })).json()).toMatchObject({ id: actor.id });
    });

    it('from dev login is an unknown caller, also for somebody whom auth knows', async () => {
      const tr = await tracker();
      await tr.signIn(admin('se4', { handle: 'se-four' }));
      const res = await tr.app.request(`${BASE}${API_PREFIX}/auth/dev-login`, {
        method: 'POST',
        headers: { origin: BASE, 'content-type': 'application/json' },
        body: JSON.stringify({ user: 'se-four' }),
      });
      const cookie = res.headers.get('set-cookie')!.split(';')[0]!;
      const { actor, caller } = await tr.probeAs({ cookie });
      expect([actor.handle, caller]).toEqual(['se-four', 'unknown']);
    });

    it('is unknown if any part that auth always says is missing', () => {
      const whole = {
        subject: 'u1',
        name: 'Ada',
        groups: [],
        role: 'user',
        sessionId: 's1',
        expiresAt: 1,
        authTime: null,
      };
      expect(callerOfSession(whole)).toMatchObject({ type: 'person', visitor: { id: 'u1' } });
      for (const part of ['subject', 'role', 'sessionId', 'expiresAt'] as const)
        expect(callerOfSession({ ...whole, [part]: null })).toBe('unknown');
    });
  });

  it('the trusted local mode is an unknown caller', async () => {
    const app = createApp({
      db: t.db,
      auth: { mode: 'trusted', actor: 'admin' },
      extensions: [(api) => void api.get('/probe', (c) => c.json(c.get('ctx').caller))],
    });
    expect(await (await app.request(`${BASE}${API_PREFIX}/probe`)).json()).toBe('unknown');
  });

  describe('the request log', () => {
    const requests = (lines: string[]) =>
      lines
        .map((l) => JSON.parse(l) as Record<string, unknown>)
        .filter((l) => l.msg === 'request' && l.path === `${API_PREFIX}/probe`);

    it('says which kind of token an agent sent, and nothing of it', async () => {
      const lines: string[] = [];
      const tr = await tracker({ lines });
      const { cookie } = await tr.signIn(admin('log1'));
      await tr.bearer(todaysAgent('log-ag1', 'log1'));
      await tr.bearer(delegated('log-ag1', 'log1'));
      await tr.bearer(systemBot('log-sys1'));
      await tr.bearer(delegated('log-ag1', 'log1', { scope: 'issues:read' })); // refused
      await tr.bearer(admin('log1'));
      await tr.bearer(service());
      await tr.probeAs({ cookie });
      await tr.probeAs({});
      expect(requests(lines).map((l) => [l.status, l.agent_via])).toEqual([
        [200, 'todays'],
        [200, 'app'],
        [200, 'app'],
        [403, 'app'],
        [200, undefined],
        [401, undefined],
        [200, undefined],
        [200, undefined],
      ]);
      const text = lines.join('\n');
      for (const secret of ['eyJ', 'Person log1', 'Agent log', 'h-log', 'issues:read', 'Newsroom'])
        expect(text).not.toContain(secret);
    });

    it('has no token when the keys cannot be fetched', async () => {
      const lines: string[] = [];
      const tr = await tracker({ lines });
      tr.server.down = true;
      await tr.bearer(systemBot('log-sys2'));
      expect(lines.join('\n')).toContain('issuer down');
      expect(lines.join('\n')).not.toMatch(/eyJ|log-sys2/);
    });
  });
});
