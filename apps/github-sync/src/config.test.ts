import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.ts';

const base = { POIETIC_AGENT_TOKEN: 'pat_test', GITHUB_TOKEN: 'ghp_test' };

describe('POIETIC_AUTH_URL', () => {
  it('defaults to auth.poietic.tech', () => {
    expect(loadConfig(base).authUrl).toBe('https://auth.poietic.tech');
  });

  it('names another auth server, as an origin', () => {
    expect(
      loadConfig({ ...base, POIETIC_AUTH_URL: 'https://Auth.Example.test:443/' }).authUrl,
    ).toBe('https://auth.example.test');
  });

  it('refuses a value that is not an https origin, naming the setting', () => {
    expect(() => loadConfig({ ...base, POIETIC_AUTH_URL: 'http://auth.example.test' })).toThrow(
      /^POIETIC_AUTH_URL: /,
    );
    expect(() => loadConfig({ ...base, POIETIC_AUTH_URL: 'https://auth.example.test/x' })).toThrow(
      /^POIETIC_AUTH_URL: /,
    );
  });
});
