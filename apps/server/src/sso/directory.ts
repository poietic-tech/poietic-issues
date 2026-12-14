/**
 * Reads the SSO issuer's directory with `@poietic-tech/auth` (issue #16 stage 3, ADR 0027).
 *
 * auth.poietic.tech owns who people are; local user rows are its cache. `refresh` pages through the directory's
 * users with the service key and hands them to core's `applyDirectory`, which refreshes names, handles and avatars and creates
 * member-group humans who have never signed in. It runs at most once per `ttlMs` (default 5 minutes) against the
 * injected clock, one fetch at a time, and fails open: an unreachable directory is logged and the local users are
 * served as they are. A failed attempt is retried after `retryMs` (default 1 minute), not on every request.
 *
 * `refreshForUnknownHandle` is for a request that named a handle nobody local has: it refreshes even inside the TTL,
 * since the person may have renamed themselves on auth moments ago, but at most once per `unknownHandleMs` (default
 * 30 seconds), so a stream of unknown handles costs the directory one read each interval (ADR 0038).
 */

import { PoieticAuthApi } from '@poietic-tech/auth';
import {
  applyDirectory,
  type DirectoryPerson,
  type ServiceContext,
} from '@poietic-tech/issues-core';
import { z } from 'zod';
import { errFields, type Logger } from '../logger.ts';

const DirectoryUserSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  handle: z.string().optional(),
  avatar_url: z.string().nullable(),
  groups: z.array(z.string()),
  kind: z.enum(['human', 'agent']),
});

export interface SsoDirectory {
  /** Brings local users in line with the directory if the last refresh is stale. Never throws. */
  refresh(ctx: ServiceContext, logger: Logger): Promise<void>;
  /**
   * Refreshes now, for a handle that matched nobody, unless one ran within `unknownHandleMs`. True when a refresh
   * succeeded (this call's or one already in flight), so the request is worth trying again. Never throws.
   */
  refreshForUnknownHandle(ctx: ServiceContext, logger: Logger): Promise<boolean>;
}

export function createSsoDirectory(opts: {
  /** The service key (`ptk_…`). Server only. */
  serviceKey: string;
  /** The directory API's origin (auth.poietic.tech). */
  baseUrl: string;
  issuer: string;
  memberGroup?: string | undefined;
  fetchImpl?: typeof fetch;
  /** Abort each directory request after this many milliseconds (default 5000). */
  fetchTimeoutMs?: number;
  ttlMs?: number;
  retryMs?: number;
  /** The least time between refreshes for unknown handles (default 30 seconds). */
  unknownHandleMs?: number;
}): SsoDirectory {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.fetchTimeoutMs ?? 5000;
  const ttlMs = opts.ttlMs ?? 5 * 60_000;
  const retryMs = opts.retryMs ?? 60_000;
  const unknownHandleMs = opts.unknownHandleMs ?? 30_000;
  const api = new PoieticAuthApi({
    serviceKey: opts.serviceKey,
    baseUrl: opts.baseUrl,
    fetchImpl: (input, init) =>
      fetchImpl(input, { ...init, signal: AbortSignal.timeout(timeoutMs) }),
  });
  let nextAt = -Infinity;
  let lastStarted = -Infinity;
  let inFlight: Promise<boolean> | null = null;

  async function run(ctx: ServiceContext, logger: Logger): Promise<boolean> {
    const started = ctx.clock.now().getTime();
    lastStarted = started;
    try {
      const people: DirectoryPerson[] = [];
      for await (const item of api.users.list()) {
        // The package passes items through unchecked; one malformed entry fails the refresh (and so fails open).
        const u = DirectoryUserSchema.parse(item);
        people.push({
          subject: u.id,
          name: u.name,
          handle: u.handle,
          avatarUrl: u.avatar_url,
          groups: u.groups,
          kind: u.kind,
        });
      }
      const { created, updated } = await applyDirectory(ctx, people, {
        issuer: opts.issuer,
        memberGroup: opts.memberGroup,
      });
      if (created.length || updated.length)
        logger.info('Refreshed users from the SSO directory', {
          created: created.length,
          updated: updated.length,
        });
      nextAt = started + ttlMs;
      return true;
    } catch (error) {
      logger.warn('SSO directory refresh failed; serving local users', errFields(error));
      nextAt = started + retryMs;
      return false;
    }
  }

  const once = (ctx: ServiceContext, logger: Logger) =>
    (inFlight ??= run(ctx, logger).finally(() => {
      inFlight = null;
    }));

  return {
    async refresh(ctx, logger) {
      if (!inFlight && ctx.clock.now().getTime() < nextAt) return;
      await once(ctx, logger);
    },
    async refreshForUnknownHandle(ctx, logger) {
      if (!inFlight && ctx.clock.now().getTime() < lastStarted + unknownHandleMs) return false;
      return once(ctx, logger);
    },
  };
}
