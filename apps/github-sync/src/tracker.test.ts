import { describe, expect, it } from 'vitest';
import { canCreateProjects } from './tracker.ts';

describe('canCreateProjects', () => {
  it('goes by what the tracker says the agent can do', () => {
    expect(canCreateProjects({ role: 'member', can: ['app.create_project'] })).toBe(true);
    expect(canCreateProjects({ role: 'admin', can: ['app.see_people'] })).toBe(false);
  });

  it('goes by the role with a tracker that does not say', () => {
    expect(canCreateProjects({ role: 'admin' })).toBe(true);
    expect(canCreateProjects({ role: 'member' })).toBe(false);
  });
});
