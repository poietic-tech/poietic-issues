import { describe, expect, it } from 'vitest';
import { canInApp, type Me } from './queries.ts';

describe('canInApp', () => {
  const me = (role: 'admin' | 'member', can: unknown[]) => ({ id: 'usr_1', role, can }) as Me;

  it('goes by what the server says the viewer can do, and not by their role', () => {
    expect(canInApp(me('member', ['app.create_project']), 'app.create_project')).toBe(true);
    expect(canInApp(me('member', ['app.create_project']), 'app.manage_webhooks')).toBe(false);
    expect(canInApp(me('admin', []), 'app.create_project')).toBe(false);
  });

  it('is no for a visitor, and until it is known', () => {
    expect(canInApp({ anonymous: true }, 'app.create_project')).toBe(false);
    expect(canInApp(undefined, 'app.create_project')).toBe(false);
  });

  it('goes by their role when the server is older than the page, and sends no `can`', () => {
    const older = (role: 'admin' | 'member') => {
      const { can: _none, ...rest } = me(role, []) as { can?: unknown };
      return rest as Me;
    };
    expect(canInApp(older('admin'), 'app.create_project')).toBe(true);
    expect(canInApp(older('member'), 'app.create_project')).toBe(false);
    expect(canInApp({ anonymous: true }, 'app.create_project')).toBe(false);
  });
});
