import { createTestContext, grant, type TestContext } from '@poietic-tech/issues-core/testing';
import { testDialect } from '@poietic-tech/issues-db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app.ts';
import { testSso } from './testing.ts';

let t: TestContext;
let app: ReturnType<typeof createApp>;
let adminToken: string;
let memberToken: string;
let sso: ReturnType<typeof testSso>;

const BASE = 'http://tracker.test';

async function call(
  method: string,
  path: string,
  opts: { token?: string | null; body?: unknown; headers?: Record<string, string> } = {},
) {
  const headers: Record<string, string> = { ...opts.headers };
  const token = opts.token === undefined ? adminToken : opts.token;
  if (token) headers.authorization = `Bearer ${token}`;
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  const res = await app.request(`${BASE}/api/v1${path}`, {
    method,
    headers,
    ...(opts.body !== undefined && { body: JSON.stringify(opts.body) }),
  });
  const text = await res.text();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const body: any = text ? JSON.parse(text) : null;
  return { status: res.status, body, headers: res.headers };
}

beforeAll(async () => {
  t = await createTestContext();
  sso = testSso(t);
  app = createApp({ db: t.db, auth: { mode: 'standard', allowDevLogin: true, sso: sso.options } });
  adminToken = await sso.bearer('admin');
  memberToken = await sso.bearer('member');
});
afterAll(() => t.destroy());

describe(`HTTP API (${testDialect()})`, () => {
  it('requires authentication and answers with problem+json', async () => {
    const res = await call('GET', '/users', { token: null });
    expect(res.status).toBe(401);
    expect(res.headers.get('content-type')).toBe('application/problem+json');
    expect(res.body).toMatchObject({
      code: 'UNAUTHENTICATED',
      status: 401,
      type: 'urn:tracker:error:UNAUTHENTICATED',
    });
    expect(res.body.requestId).toBe(res.headers.get('x-request-id'));
  });

  it('rejects an old trk_ bearer with a 401, with or without SSO, never falling back to the cookie', async () => {
    const login = await call('POST', '/auth/dev-login', { token: null, body: { user: 'member' } });
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    const plain = createApp({ db: t.db, auth: { mode: 'standard', allowDevLogin: true } });
    for (const target of [app, plain]) {
      for (const headers of [{}, { cookie }] as Record<string, string>[]) {
        const res = await target.request(`${BASE}/api/v1/me`, {
          headers: { ...headers, authorization: 'Bearer trk_abc' },
        });
        expect(res.status).toBe(401);
        expect(res.headers.get('content-type')).toBe('application/problem+json');
        expect(((await res.json()) as { code: string }).code).toBe('UNAUTHENTICATED');
      }
    }
    // The cookie on its own still works, so the 401s above did not come from a dead session.
    expect((await call('GET', '/me', { token: null, headers: { cookie } })).body.handle).toBe(
      'member',
    );
  });

  it('no longer serves the API-token routes', async () => {
    for (const [method, path] of [
      ['POST', '/users/admin/tokens'],
      ['GET', '/users/admin/tokens'],
      ['DELETE', '/tokens/x'],
      ['POST', '/auth/token-login'],
    ] as const) {
      const body = method === 'GET' ? undefined : { name: 'x', token: 'trk_abc' };
      const res = await call(method, path, body === undefined ? {} : { body });
      expect([res.status, res.body.code], `${method} ${path}`).toEqual([404, 'NOT_FOUND']);
    }
  });

  it('creates projects and issues and resolves human refs', async () => {
    const project = await call('POST', '/projects', { body: { key: 'api', name: 'API' } });
    expect(project.status).toBe(201);
    await grant(t, 'API', t.member, 'editor');
    expect(project.body.key).toBe('API');
    expect(
      (await call('POST', '/projects', { token: memberToken, body: { key: 'NOPE', name: 'x' } }))
        .body.code,
    ).toBe('FORBIDDEN');

    const created = await call('POST', '/projects/API/issues', {
      token: memberToken,
      body: { title: 'Hello from the API', priority: 2, assignee: 'me' },
    });
    expect(created.status).toBe(201);
    expect(created.headers.get('etag')).toBe('"v1"');
    expect(created.headers.get('location')).toBe('/api/v1/issues/API-1');
    expect(created.body).toMatchObject({
      key: 'API-1',
      assignee: { handle: 'member' },
      status: { name: 'Todo' },
    });

    const byKey = await call('GET', '/issues/api-1');
    expect(byKey.body.id).toBe(created.body.id);
    expect((await call('GET', `/issues/${created.body.id}`)).body.key).toBe('API-1');
    expect((await call('GET', '/users/me', { token: memberToken })).body.handle).toBe('member');
  });

  it("sets a project's default issue type and applies it to new issues", async () => {
    expect(
      (await call('POST', '/projects', { body: { key: 'DFT', name: 'Default' } })).status,
    ).toBe(201);
    expect((await call('GET', '/projects/DFT')).body.defaultTypeId).toBeNull();
    const patched = await call('PATCH', '/projects/DFT', { body: { defaultType: 'bug' } });
    expect(patched.status).toBe(200);
    const types = (await call('GET', '/projects/DFT/issue-types')).body.data as {
      id: string;
      name: string;
    }[];
    expect(patched.body.defaultTypeId).toBe(types.find((x) => x.name === 'Bug')!.id);
    const created = await call('POST', '/projects/DFT/issues', { body: { title: 'typed' } });
    expect(created.body.type).toMatchObject({ name: 'Bug' });
    const none = await call('POST', '/projects/DFT/issues', { body: { title: 'x', type: null } });
    expect(none.body.type).toBeNull();
    const bad = await call('PATCH', '/projects/DFT', { body: { defaultType: 'Epic' } });
    expect(bad.status).toBe(404);
    const cleared = await call('PATCH', '/projects/DFT', { body: { defaultType: null } });
    expect(cleared.body.defaultTypeId).toBeNull();
  });

  it('sets a default issue type when creating a project, and advertises it in the issue schema', async () => {
    const made = await call('POST', '/projects', {
      body: { key: 'DFU', name: 'Default at create', defaultType: 'task' },
    });
    expect(made.status).toBe(201);
    const types = (await call('GET', '/projects/DFU/issue-types')).body.data as {
      id: string;
      name: string;
    }[];
    expect(made.body.defaultTypeId).toBe(types.find((x) => x.name === 'Task')!.id);
    const schema = (await call('GET', '/projects/DFU/schema/issue')).body;
    expect(schema['x-default-type']).toBe('Task');
    expect(schema.create.properties.type.default).toBe('Task');

    const bad = await call('POST', '/projects', {
      body: { key: 'DFV', name: 'Bad default', defaultType: 'Epic' },
    });
    expect(bad.status).toBe(404);
    expect((await call('GET', '/projects/DFV')).status).toBe(404);
  });

  it('validates input with field-level errors', async () => {
    const res = await call('POST', '/projects/API/issues', { body: { title: '', priority: 9 } });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
    expect(res.body.errors.map((e: { path: string }) => e.path).sort()).toEqual([
      'priority',
      'title',
    ]);
    const malformed = await app.request(`${BASE}/api/v1/projects/API/issues`, {
      method: 'POST',
      headers: { authorization: `Bearer ${adminToken}`, 'content-type': 'application/json' },
      body: '{nope',
    });
    expect(malformed.status).toBe(400);
    expect((await call('GET', '/nope')).body.code).toBe('NOT_FOUND');
  });

  it('enforces If-Match versions', async () => {
    const issue = (await call('POST', '/projects/API/issues', { body: { title: 'Versioned' } }))
      .body;
    const ok = await call('PATCH', `/issues/${issue.key}`, {
      body: { priority: 1 },
      headers: { 'if-match': '"v1"' },
    });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('etag')).toBe('"v2"');
    const stale = await call('PATCH', `/issues/${issue.key}`, {
      body: { priority: 3 },
      headers: { 'if-match': '"v1"' },
    });
    expect(stale.status).toBe(412);
    expect(stale.body.code).toBe('VERSION_MISMATCH');
  });

  it('lists with query-parameter filters, sorting and cursors', async () => {
    await call('POST', '/projects', { body: { key: 'QRY', name: 'Query' } });
    await call('POST', '/projects/QRY/labels', { body: { name: 'bug' } });
    for (const [title, priority, labels] of [
      ['Alpha crash', 1, ['bug']],
      ['Beta', 2, []],
      ['Gamma crash', 3, ['bug']],
      ['Delta', 4, []],
    ] as const) {
      await call('POST', '/projects/QRY/issues', { body: { title, priority, labels } });
    }
    const titles = async (qs: string) =>
      (await call('GET', `/projects/QRY/issues?${qs}`)).body.data.map(
        (i: { title: string }) => i.title,
      );
    expect(await titles('label=bug&sort=title')).toEqual(['Alpha crash', 'Gamma crash']);
    expect(await titles('priority.gte=3&sort=-priority')).toEqual(['Delta', 'Gamma crash']);
    expect(await titles('q=crash&sort=priority')).toEqual(['Alpha crash', 'Gamma crash']);
    expect(await titles('priority=1,4&sort=title')).toEqual(['Alpha crash', 'Delta']);
    expect(await titles('assignee=none&status=Todo&sort=title')).toHaveLength(4);
    expect(
      await titles(
        `filter=${encodeURIComponent(JSON.stringify({ conditions: [{ field: 'title', op: 'eq', value: 'Beta' }] }))}`,
      ),
    ).toEqual(['Beta']);

    const page1 = await call('GET', '/projects/QRY/issues?sort=title&limit=3');
    expect(page1.body.data).toHaveLength(3);
    const page2 = await call(
      'GET',
      `/projects/QRY/issues?sort=title&limit=3&cursor=${page1.body.nextCursor}`,
    );
    expect(page2.body.data.map((i: { title: string }) => i.title)).toEqual(['Gamma crash']);
    expect(page2.body.nextCursor).toBeNull();

    const bad = await call('GET', '/projects/QRY/issues?priority.like=1');
    expect(bad.body.code).toBe('VALIDATION_FAILED');
    expect((await call('GET', '/projects/QRY/issues?sort=nope')).status).toBe(400);

    const search = await call('POST', '/issues/search', {
      body: {
        filter: { conditions: [{ field: 'text', op: 'contains', value: 'crash' }] },
        sort: [{ field: 'title' }],
      },
    });
    expect(search.body.data.map((i: { key: string }) => i.key)).toEqual(['QRY-1', 'QRY-3']);

    // The cross-project listing takes the same query parameters as a project's.
    const across = await call('GET', '/issues?q=crash&sort=title&statusCategory=unstarted');
    expect(across.status).toBe(200);
    expect(across.body.data.map((i: { key: string }) => i.key)).toEqual(['QRY-1', 'QRY-3']);
    const paged = await call('GET', '/issues?q=crash&sort=title&limit=1');
    expect(paged.body.data).toHaveLength(1);
    expect(paged.body.nextCursor).not.toBeNull();
  });

  it('sorts by status, type and assignee, with cursors', async () => {
    await call('POST', '/projects', { body: { key: 'SRT', name: 'Sorting' } });
    const member = (await call('GET', '/me', { token: memberToken })).body;
    const admin = (await call('GET', '/me')).body;
    for (const [title, status, type, assignee] of [
      ['one', 'Done', 'Task', admin.handle],
      ['two', 'Backlog', null, null],
      ['three', 'In Progress', 'Bug', member.handle],
      ['four', 'Todo', 'Feature', null],
    ] as const) {
      await call('POST', '/projects/SRT/issues', { body: { title, status, type, assignee } });
    }
    const titles = async (sort: string) =>
      (await call('GET', `/projects/SRT/issues?sort=${sort}`)).body.data.map(
        (i: { title: string }) => i.title,
      );
    expect(await titles('status')).toEqual(['two', 'four', 'three', 'one']);
    expect(await titles('-status')).toEqual(['one', 'three', 'four', 'two']);
    expect(await titles('type,title')).toEqual(['three', 'four', 'one', 'two']);
    expect(await titles('-type,title')).toEqual(['two', 'one', 'four', 'three']);
    const byName = [admin, member].sort((a, b) =>
      a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1,
    );
    const assigned = [admin, member].map((u, n) => [u.handle, ['one', 'three'][n]]);
    const titleOf = (u: { handle: string }) => assigned.find(([h]) => h === u.handle)![1];
    expect(await titles('assignee,title')).toEqual([...byName.map(titleOf), 'four', 'two']);

    const page1 = await call('GET', '/projects/SRT/issues?sort=type,title&limit=3');
    expect(page1.body.nextCursor).not.toBeNull();
    const page2 = await call(
      'GET',
      `/projects/SRT/issues?sort=type,title&limit=3&cursor=${page1.body.nextCursor}`,
    );
    expect(page2.body.data.map((i: { title: string }) => i.title)).toEqual(['two']);
    expect(page1.body.data[0].status.position).toEqual(expect.any(Number));
  });

  it('replays idempotent POSTs and rejects key reuse', async () => {
    const headers = { 'idempotency-key': 'create-once' };
    const first = await call('POST', '/projects/API/issues', { body: { title: 'Once' }, headers });
    const again = await call('POST', '/projects/API/issues', { body: { title: 'Once' }, headers });
    expect(again.status).toBe(201);
    expect(again.headers.get('idempotent-replayed')).toBe('true');
    expect(again.body.id).toBe(first.body.id);
    const reused = await call('POST', '/projects/API/issues', {
      body: { title: 'Different' },
      headers,
    });
    expect(reused.status).toBe(422);
    expect(reused.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
    // Keys are per actor.
    const other = await call('POST', '/projects/API/issues', {
      token: memberToken,
      body: { title: 'Once' },
      headers,
    });
    expect(other.body.id).not.toBe(first.body.id);
  });

  it('supports comments, links, labels, children, activity, delete/restore', async () => {
    const a = (await call('POST', '/projects/API/issues', { body: { title: 'Parent' } })).body;
    const b = (
      await call('POST', '/projects/API/issues', { body: { title: 'Child', parent: a.key } })
    ).body;
    expect(
      (await call('GET', `/issues/${a.key}/children`)).body.data.map((i: { key: string }) => i.key),
    ).toEqual([b.key]);

    const comment = await call('POST', `/issues/${a.key}/comments`, {
      body: { body: 'Looks good' },
    });
    expect(comment.status).toBe(201);
    expect(
      (
        await call('PATCH', `/comments/${comment.body.id}`, {
          token: memberToken,
          body: { body: 'x' },
        })
      ).status,
    ).toBe(403);

    const link = await call('POST', `/issues/${a.key}/links`, {
      body: { type: 'blocks', target: b.key },
    });
    expect(link.body).toMatchObject({ direction: 'outward', label: 'blocks' });
    expect((await call('GET', `/issues/${b.key}/links`)).body.data[0].label).toBe('is blocked by');
    expect((await call('GET', '/link-types')).body.data.map((t: { key: string }) => t.key)).toEqual(
      ['blocks', 'duplicates', 'relates'],
    );
    expect((await call('DELETE', `/links/${link.body.id}`)).status).toBe(204);

    await call('POST', '/projects/API/labels', { body: { name: 'urgent' } });
    const labeled = await call('POST', `/issues/${a.key}/labels`, { body: { add: ['urgent'] } });
    expect(labeled.body.labels.map((l: { name: string }) => l.name)).toEqual(['urgent']);

    const activity = await call('GET', `/issues/${a.key}/activity`);
    expect(activity.body.data.map((e: { type: string }) => e.type)).toEqual([
      'issue.created',
      'comment.created',
      'link.created',
      'link.deleted',
      'issue.updated',
    ]);

    expect((await call('DELETE', `/issues/${b.key}`)).body.deletedAt).not.toBeNull();
    expect((await call('POST', `/issues/${b.key}/restore`)).body.deletedAt).toBeNull();
    expect(
      (await call('DELETE', `/issues/${b.key}?permanent=true`, { token: memberToken })).status,
    ).toBe(403);
  });

  it('moves issues and bulk-updates them', async () => {
    const x = (await call('POST', '/projects/API/issues', { body: { title: 'X' } })).body;
    const moved = await call('POST', `/issues/${x.key}/move`, {
      body: { status: 'In Progress', position: 'bottom' },
    });
    expect(moved.body.status.name).toBe('In Progress');
    const bulk = await call('POST', '/issues/bulk', {
      body: { issues: [x.key, 'API-1'], patch: { priority: 4 } },
    });
    expect(bulk.body.data.map((i: { priority: number }) => i.priority)).toEqual([4, 4]);
  });

  it('manages custom fields and filters issues by them', async () => {
    const field = await call('POST', '/projects/API/fields', {
      body: {
        key: 'env',
        name: 'Environment',
        type: 'select',
        options: [{ value: 'prod' }, { value: 'staging' }],
      },
    });
    expect(field.status).toBe(201);
    const issue = await call('POST', '/projects/API/issues', {
      body: { title: 'Prod incident', customFields: { env: 'prod' } },
    });
    expect(issue.body.customFields).toEqual({ env: 'prod' });
    const listed = await call('GET', '/projects/API/issues?cf.env=prod');
    expect(listed.body.data.map((i: { key: string }) => i.key)).toEqual([issue.body.key]);
    const option = await call('POST', `/fields/${field.body.id}/options`, {
      body: { value: 'dev' },
    });
    expect(option.body.options.map((o: { value: string }) => o.value)).toEqual([
      'prod',
      'staging',
      'dev',
    ]);
    const archived = await call('PATCH', `/fields/${field.body.id}`, { body: { archived: true } });
    expect(archived.body.archivedAt).not.toBeNull();
    expect((await call('GET', '/projects/API/fields')).body.data).toHaveLength(0);
    expect((await call('DELETE', `/fields/${field.body.id}`, { token: memberToken })).status).toBe(
      403,
    );
  });

  it('describes the issue input schema with live enums for agents', async () => {
    const res = await call('GET', '/projects/API/schema/issue');
    expect(res.status).toBe(200);
    expect(res.body.create.properties.status.enum).toContain('In Progress');
    expect(res.body.create.properties.labels.items.enum).toContain('urgent');
    expect(res.body.create.required).toEqual(['title']);
  });

  it('reads the event log with cursors', async () => {
    const all = await call('GET', '/events?limit=1000');
    const seqs = all.body.data.map((e: { seq: number }) => e.seq);
    const tail = await call('GET', `/events?after=${seqs.at(-2)}`);
    expect(tail.body.data.map((e: { seq: number }) => e.seq)).toEqual([seqs.at(-1)]);
    const issueEvents = await call('GET', '/events?issue=API-1&types=issue.created');
    expect(issueEvents.body.data).toHaveLength(1);
  });

  it('manages views', async () => {
    const views = await call('GET', '/projects/API/views');
    const board = views.body.data.find((v: { layout: string }) => v.layout === 'board');
    const updated = await call('PATCH', `/views/${board.id}`, {
      body: {
        config: {
          ...board.config,
          board: { ...board.config.board, cardFields: ['key', 'estimate'] },
        },
      },
    });
    expect(updated.body.config.board.cardFields).toEqual(['key', 'estimate']);
    const personal = await call('POST', '/projects/API/views', {
      token: memberToken,
      body: { name: 'Mine', layout: 'list' },
    });
    expect(personal.body.ownerId).not.toBeNull();
    expect((await call('GET', `/views/${personal.body.id}`)).status).toBe(404); // other users can't see it
  });

  it('signs in the web UI with a cookie session and blocks cross-site writes', async () => {
    const config = await call('GET', '/auth/config', { token: null });
    expect(config.body.devLogin).toBe(true);
    expect(config.body.users.map((u: { handle: string }) => u.handle)).toContain('member');

    const login = await call('POST', '/auth/dev-login', { token: null, body: { user: 'member' } });
    expect(login.status).toBe(200);
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    expect(login.headers.get('set-cookie')).toMatch(/HttpOnly/i);

    expect((await call('GET', '/me', { token: null, headers: { cookie } })).body.handle).toBe(
      'member',
    );
    const sameOrigin = await call('POST', '/projects/API/issues', {
      token: null,
      headers: { cookie, origin: BASE },
      body: { title: 'From the browser' },
    });
    expect(sameOrigin.status).toBe(201);
    const crossSite = await call('POST', '/projects/API/issues', {
      token: null,
      headers: { cookie, origin: 'https://evil.example' },
      body: { title: 'CSRF' },
    });
    expect(crossSite.status).toBe(403);

    await call('POST', '/auth/logout', { token: null, headers: { cookie, origin: BASE } });
    expect((await call('GET', '/me', { token: null, headers: { cookie } })).body).toEqual({
      anonymous: true,
    });
  });

  it('refuses dev login unless enabled, and trusted mode acts as a fixed user', async () => {
    const strict = createApp({ db: t.db, auth: { mode: 'standard' } });
    const res = await strict.request(`${BASE}/api/v1/auth/dev-login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ user: 'admin' }),
    });
    expect(res.status).toBe(403);

    const trusted = createApp({ db: t.db, auth: { mode: 'trusted', actor: 'bot' } });
    const me = await trusted.request(`${BASE}/api/v1/me`);
    expect(((await me.json()) as { handle: string }).handle).toBe('bot');
  });

  it('serves the OpenAPI document and API reference', async () => {
    const doc = await app.request(`${BASE}/api/v1/openapi.json`);
    expect(doc.status).toBe(200);
    const body = (await doc.json()) as { openapi: string; paths: Record<string, unknown> };
    expect(body.openapi).toBe('3.1.0');
    expect(Object.keys(body.paths)).toContain('/issues/{issue}');
    expect((await app.request(`${BASE}/api/docs`)).status).toBe(200);
    expect((await app.request(`${BASE}/healthz`)).status).toBe(200);
  });
});
