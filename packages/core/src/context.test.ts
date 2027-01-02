import type { RequestCaller } from '@poietic-tech/auth';
import type { Db } from '@poietic-tech/issues-db';
import { describe, expect, it } from 'vitest';
import { type Actor, ANONYMOUS_ACTOR, createContext, SYSTEM_ACTOR, withActor } from './context.ts';

const db = {} as Db;
const ada: Actor = {
  id: 'usr_ada',
  handle: 'ada',
  name: 'Ada',
  kind: 'human',
  role: 'admin',
  groups: [],
};
const caller: RequestCaller = {
  type: 'person',
  visitor: {
    id: 'auth-ada',
    name: 'Ada',
    role: 'user',
    groups: [],
    kind: 'human',
    owner: null,
    sessionId: 's1',
    expiresAt: 1,
    authenticatedAt: null,
  },
};

describe('the caller in a context', () => {
  it('is the one that the transport gives', () => {
    expect(createContext(db, ada, { caller }).caller).toBe(caller);
    expect(createContext(db, ANONYMOUS_ACTOR, { caller: null }).caller).toBeNull();
  });

  it('is the tracker itself for its own actor, and otherwise unknown', () => {
    expect(createContext(db, SYSTEM_ACTOR).caller).toBe('system');
    expect(createContext(db, ada).caller).toBe('unknown');
    expect(createContext(db, ANONYMOUS_ACTOR).caller).toBe('unknown');
    // Somebody who acts as the built-in user isn't the tracker's own work.
    expect(createContext(db, { ...SYSTEM_ACTOR }).caller).toBe('unknown');
  });

  it("is never kept for another actor: not a person's, and not the tracker's", () => {
    const asAda = createContext(db, ada, { caller, requestId: 'req_1' });
    const asSystem = withActor(asAda, SYSTEM_ACTOR);
    expect(asSystem.caller).toBe('system');
    expect(asSystem.requestId).toBe('req_1');
    expect(withActor(asAda, { ...ada, id: 'usr_bo' }).caller).toBe('unknown');
    expect(withActor(asAda, ANONYMOUS_ACTOR).caller).toBe('unknown');
    expect(withActor(asSystem, ada).caller).toBe('unknown');
  });
});
