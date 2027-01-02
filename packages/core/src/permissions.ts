import { isAdminRole } from '@poietic-tech/issues-schema';
import type { Actor, ServiceContext } from './context.ts';

/** An actor that is not anonymous: a stored user (human, agent) or the system actor. */
export type KnownActor = Actor & { kind: Exclude<Actor['kind'], 'anonymous'> };

/** Admins and the system actor (whose role is admin), by the access policy's admin role. */
export function isAdmin(ctx: Pick<ServiceContext, 'actor'>): boolean {
  return isAdminRole(ctx.actor.role);
}
