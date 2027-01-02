/**
 * Who sent a request, as the issuer vouched for them. `@poietic-tech/auth` reads the token; this says what the
 * tracker makes of it while it still decides every permission itself.
 */

import type { RequestCaller } from '@poietic-tech/auth';
import { forbidden, type SessionIdentity, type SsoIdentity } from '@poietic-tech/issues-core';

/** What an agent sent: a token for this app, or today's identity token. Undefined for anybody else. */
export function agentTokenKind(caller: RequestCaller): 'app' | 'todays' | undefined {
  if (caller.type === 'delegated') return 'app';
  return caller.type === 'todays-agent' ? 'todays' : undefined;
}

/**
 * Refuses a token that gives less than all of the actor's access: one with a scope, one that somebody else asked for,
 * or one of a run that another bot started. The tracker can't apply these limits, and without them the caller would
 * get too much. That they are there is enough, whatever they say.
 */
export function refuseLimits(caller: RequestCaller): void {
  if (caller.type !== 'delegated') return;
  const { scope, requester, act } = caller.claims;
  if (scope !== undefined || requester !== undefined || act.act !== undefined)
    throw forbidden("This token carries limits that the tracker can't apply yet");
}

/**
 * The identity that acts here, and when its token expires, in Unix seconds. Null for another app that calls for
 * nobody: it is no user of the tracker.
 */
export function actingIdentity(
  caller: RequestCaller,
  issuer: string,
): { identity: SsoIdentity; expiresAt: number } | null {
  switch (caller.type) {
    case 'person':
    case 'todays-agent': {
      const { id, name, handle, role, groups, kind, owner, expiresAt } = caller.visitor;
      return {
        identity: { issuer, subject: id, name, handle, role, groups, kind, owner },
        expiresAt,
      };
    }
    case 'delegated': {
      const { act, sub, kind, role, exp } = caller.claims;
      return {
        identity: {
          issuer,
          subject: act.sub,
          name: act.name,
          handle: act.handle,
          // The role of whoever it acts for. An agent never gets anything by it.
          role,
          groups: act.groups,
          kind: 'agent',
          // A system bot acts as itself: nobody owns it.
          owner: kind === 'human' ? sub : null,
        },
        expiresAt: exp,
      };
    }
    default:
      return null;
  }
}

/**
 * The person whose session it is, with the role that the issuer gave them, not the tracker's. 'unknown' if the session
 * doesn't say: it is from before migration 0014, or wasn't made by the issuer. No handle is given, because the
 * tracker's may differ from the issuer's.
 */
export function callerOfSession(row: SessionIdentity): RequestCaller | 'unknown' {
  const { subject, name, groups, role, sessionId, expiresAt, authTime } = row;
  if (subject === null || role === null || sessionId === null || expiresAt === null)
    return 'unknown';
  return {
    type: 'person',
    visitor: {
      id: subject,
      name,
      role,
      groups: [...groups],
      kind: 'human',
      owner: null,
      sessionId,
      expiresAt,
      authenticatedAt: authTime,
    },
  };
}
