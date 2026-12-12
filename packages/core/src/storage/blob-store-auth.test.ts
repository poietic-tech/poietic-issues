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

  it('is auth.poietic.tech by default, whatever the SSO issuer', async () => {
    expect(await exchangeOrigin({})).toBe('https://auth.poietic.tech');
    expect(await exchangeOrigin({ POIETIC_ISSUES_SSO_ISSUER: 'https://sso.example.test' })).toBe(
      'https://auth.poietic.tech',
    );
  });

  it('is POIETIC_ISSUES_ARTIFACTS_AUTH_URL, as an origin', async () => {
    expect(
      await exchangeOrigin({ POIETIC_ISSUES_ARTIFACTS_AUTH_URL: 'https://Auth.Example.test/' }),
    ).toBe('https://auth.example.test');
    expect(
      await exchangeOrigin({ POIETIC_ISSUES_ARTIFACTS_AUTH_URL: 'http://localhost:8787' }),
    ).toBe('http://localhost:8787');
  });

  it('refuses plain http off loopback, and paths, naming the setting', () => {
    for (const value of ['http://auth.example.test', 'https://auth.example.test/x'])
      expect(() =>
        artifactsFromEnv({
          POIETIC_ISSUES_ARTIFACTS_AGENT_TOKEN: 'pat_test',
          POIETIC_ISSUES_ARTIFACTS_AUTH_URL: value,
        }),
      ).toThrow(/^POIETIC_ISSUES_ARTIFACTS_AUTH_URL: /);
  });
});
