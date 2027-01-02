import type { RequestCaller } from '@poietic-tech/auth';
import type { Db } from '@poietic-tech/issues-db';
import { type EntityKind, newId } from '@poietic-tech/issues-schema';
import { ownPermissions } from './access/own.ts';
import type { Permissions } from './access/permissions.ts';

/** The authenticated principal performing an operation. Humans and agents are both actors. */
export interface Actor {
  id: string;
  handle: string;
  name: string;
  kind: 'human' | 'agent' | 'system' | 'anonymous';
  role: 'admin' | 'member';
  /** The auth.poietic.tech groups the credential carries; `[]` when it has none or the transport has no groups. */
  groups: readonly string[];
}

/**
 * Who sent the request, as authorize is told. Null is somebody signed out, 'system' the tracker itself, and 'unknown'
 * somebody of whom auth's facts aren't known: a session from before migration 0014, or no auth here. It decides
 * nothing: that is `permissions`.
 */
export type Caller = RequestCaller | null | 'system' | 'unknown';

export interface Clock {
  now(): Date;
}

export interface IdGenerator {
  (kind: EntityKind): string;
}

/**
 * Everything a service needs, passed explicitly (no globals). Transports build one per request:
 * the HTTP server from the authenticated request, the CLI's local mode from its trusted actor,
 * tests with a fixed clock and deterministic ids.
 */
export interface ServiceContext {
  db: Db;
  actor: Actor;
  /** Who sent the request. Like `permissions`, never copied to another actor's context. */
  caller: Caller;
  clock: Clock;
  ids: IdGenerator;
  /** What `actor` may do. Made with the context, never copied to another actor's: use `withActor`. */
  permissions: Permissions;
  /** Correlates events with the request that caused them (echoed in event payloads). */
  requestId?: string;
  /** Why the change was made (one line, from `X-Change-Reason`), stored on the events it causes. */
  reason?: string;
}

export const systemClock: Clock = { now: () => new Date() };

export const SYSTEM_ACTOR: Actor = {
  id: 'usr_system',
  handle: 'system',
  name: 'System',
  kind: 'system',
  role: 'admin',
  groups: [],
};

/**
 * The actor for requests without credentials (or with a pending or deactivated user's). It can read
 * public projects and nothing else (ADR 0021). `role: 'member'` keeps every existing admin check closed.
 */
export const ANONYMOUS_ACTOR: Actor = {
  id: 'usr_anonymous',
  handle: 'anonymous',
  name: 'Anonymous',
  kind: 'anonymous',
  role: 'member',
  groups: [],
};

export function isAnonymous(ctx: Pick<ServiceContext, 'actor'>): boolean {
  return ctx.actor.kind === 'anonymous';
}

/** All that an actor says about the caller. */
const callerFor = (actor: Actor): Caller => (actor === SYSTEM_ACTOR ? 'system' : 'unknown');

export function createContext(
  db: Db,
  actor: Actor,
  overrides: Partial<Omit<ServiceContext, 'db' | 'actor' | 'permissions'>> = {},
): ServiceContext {
  return {
    db,
    actor,
    caller: callerFor(actor),
    clock: systemClock,
    ids: newId,
    ...overrides,
    permissions: ownPermissions({ db, actor }),
  };
}

/** Returns a copy of the context acting as a different actor: with that actor's permissions, and without the caller. */
export function withActor(ctx: ServiceContext, actor: Actor): ServiceContext {
  return {
    ...ctx,
    actor,
    caller: callerFor(actor),
    permissions: ownPermissions({ db: ctx.db, actor }),
  };
}

export function nowIso(ctx: Pick<ServiceContext, 'clock'>): string {
  return ctx.clock.now().toISOString();
}
