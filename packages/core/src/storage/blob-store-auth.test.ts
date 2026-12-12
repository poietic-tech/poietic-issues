import { afterEach, describe, expect, it, vi } from 'vitest';
import { artifactsFromEnv } from './blob-store.ts';

/** The first origin the artifacts store's agent calls: where it exchanges its token. */
async function exchangeOrigin(env: Record<string, string | undefined>): Promise<string> {
  const seen: string[] = [];
  vi.stubGlobal('fetch', async (input: string | URL | Request) => {
    seen.push(new URL(input instanceof Request ? input.url : String(input)).origin);
    return new Response('{}', { status: 503 });
  });
  const store = artifactsFromEnv({ POIETIC_ISSUES_ARTIFACTS_AGENT_TOKEN: 'pat_test', ...env });
  await store.get('k').catch(() => {});
  expect(seen.length).toBeGreaterThan(0);
  return seen[0]!;
}

describe('artifactsFromEnv: the auth server its agent signs in at', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is the SSO issuer the tracker trusts', async () => {
    expect(await exchangeOrigin({ POIETIC_ISSUES_SSO_ISSUER: 'https://auth.example.test/' })).toBe(
      'https://auth.example.test',
    );
  });

  it('is auth.poietic.tech without an issuer', async () => {
    expect(await exchangeOrigin({})).toBe('https://auth.poietic.tech');
  });
});
