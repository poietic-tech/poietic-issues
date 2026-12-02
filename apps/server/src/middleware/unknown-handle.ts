/**
 * A request that names a user by a handle nobody local has gets one more try after a directory refresh (ADR 0038).
 *
 * Handles are the issuer's, and local users are a cache of its directory refreshed at most every few minutes, so a
 * handle renamed on auth.poietic.tech moments ago would otherwise be "not found" until something lists users. The
 * handler is run again with the same, already validated, input; the first attempt's transaction has rolled back, and
 * the retry stays inside the request's idempotency claim. Only a signed-in request triggers a refresh, and the
 * directory rate-limits it, so naming unknown handles cannot be used to hammer the issuer.
 */

import { SYSTEM_ACTOR, unknownHandleOf, withActor } from '@poietic-tech/issues-core';
import type { Context, Next } from 'hono';
import type { AppEnv } from '../env.ts';
import type { SsoDirectory } from '../sso/directory.ts';

type Handler = (c: Context<AppEnv>, next: Next) => unknown;

export function retryOnUnknownHandle<H extends Handler>(handler: H, directory: SsoDirectory): H {
  const retrying = async (c: Context<AppEnv>, next: Next) => {
    try {
      return await handler(c, next);
    } catch (error) {
      if (!unknownHandleOf(error) || !c.get('actor')) throw error;
      const logger = c.get('logger');
      const refreshed = await directory.refreshForUnknownHandle(
        withActor(c.get('ctx'), SYSTEM_ACTOR),
        logger,
      );
      if (!refreshed) throw error;
      logger.debug({ handle: unknownHandleOf(error) }, 'Unknown handle: refreshed users, retrying');
      return handler(c, next);
    }
  };
  return retrying as unknown as H;
}
