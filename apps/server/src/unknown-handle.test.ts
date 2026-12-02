import { createTestContext, type TestContext } from '@poietic-tech/issues-core/testing';
import { testDialect } from '@poietic-tech/issues-db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app.ts';
import { createSsoDirectory } from './sso/directory.ts';
import { testSso } from './testing.ts';

// ADR 0038: someone renames their handle on auth.poietic.tech; within the directory TTL, the tracker's copy still has
// the old one. A request naming the new handle refreshes the directory once and is tried again.

const BASE = 'http://tracker.test';
const ISS = 'https://auth.example.test';
let t: TestContext;
let app: ReturnType<typeof createApp>;
let adminToken: string;
let now = Date.parse('2026-12-02T00:00:00Z');
/** The directory's one person, whose handle the tests change as auth would. */
const person = { id: 'kt', name: 'karttoon', handle: 'user-6c4cb065' };
let reads = 0;

const fetchImpl = (async () => {
  reads++;
  return Response.json({
    users: [
      { ...person, avatar_url: null, groups: ['crew'], kind: 'human', owner: null, created_at: 0 },
    ],
    next_cursor: null,
  });
}) as typeof fetch;

async function call(
  method: string,
  path: string,
  body?: unknown,
  token: string | null = adminToken,
) {
  const headers: Record<string, string> = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await app.request(`${BASE}/api/v1${path}`, {
    method,
    headers,
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { status: res.status, body: (text ? JSON.parse(text) : null) as any };
}

/** Renames the person on the issuer, then lets the rate limit lapse so the next unknown handle may refresh. */
function renameOnIssuer(handle: string) {
  person.handle = handle;
  now += 31_000;
}

beforeAll(async () => {
  t = await createTestContext();
  const sso = testSso(t);
  const directory = createSsoDirectory({
    serviceKey: 'ptk_test',
    baseUrl: ISS,
    issuer: ISS,
    memberGroup: 'crew',
    fetchImpl,
  });
  app = createApp({
    db: t.db,
    clock: { now: () => new Date(now) },
    auth: { mode: 'standard', sso: { ...sso.options, memberGroup: 'crew', directory } },
  });
  adminToken = await sso.bearer('admin');
  // The first listing brings the person in under their old handle, and starts the five-minute TTL.
  expect(
    (await call('GET', '/users')).body.data.map((u: { handle: string }) => u.handle),
  ).toContain('user-6c4cb065');
  expect((await call('POST', '/projects', { key: 'HND', name: 'Handles' })).status).toBe(201);
});
afterAll(() => t.destroy());

describe(`a handle renamed on the issuer (${testDialect()})`, () => {
  it('is found by the next request that names it, inside the directory TTL', async () => {
    renameOnIssuer('karttoon');
    const before = reads;
    const res = await call('GET', '/users/karttoon');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ handle: 'karttoon', name: 'karttoon' });
    expect(reads).toBe(before + 1);
  });

  it('can be assigned, and filtered on, as soon as it is renamed', async () => {
    renameOnIssuer('kart');
    const created = await call('POST', '/projects/HND/issues', {
      title: 'For kart',
      assignee: 'kart',
    });
    expect(created.status).toBe(201);
    expect(created.body.assignee).toMatchObject({ handle: 'kart' });

    renameOnIssuer('karttoon');
    const listed = await call('GET', '/projects/HND/issues?assignee=karttoon');
    expect(listed.status).toBe(200);
    expect(listed.body.data.map((i: { title: string }) => i.title)).toEqual(['For kart']);
  });

  it('a handle nobody has is still not found, after one directory read, and the next miss waits its turn', async () => {
    now += 31_000;
    const before = reads;
    const missing = await call('GET', '/users/nobody-at-all');
    expect([missing.status, missing.body.code]).toEqual([404, 'NOT_FOUND']);
    expect(reads).toBe(before + 1);

    // Within the interval, another unknown handle doesn't read the directory again.
    const again = await call('POST', '/projects/HND/issues', {
      title: 'x',
      assignee: 'also-nobody',
    });
    expect([again.status, again.body.code]).toEqual([404, 'NOT_FOUND']);
    expect(reads).toBe(before + 1);
  });

  it('ids and `me` never refresh, and neither do anonymous requests', async () => {
    now += 31_000;
    const before = reads;
    expect((await call('GET', '/users/usr_01m84zs4gxfzwty4r92ex88wh7')).status).toBe(404);
    expect((await call('GET', '/users/karttoon', undefined, null)).status).toBe(401);
    expect(reads).toBe(before);
  });
});
