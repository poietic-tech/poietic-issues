/**
 * Verifies the SSO issuer's cookie JWT with `@poietic-tech/auth` (ADR 0022).
 *
 * The package checks ES256, `iss`, `aud`, `exp` and `iat` against the issuer's JWKS and returns claims or null. It
 * caches keys per JWKS URL (0.8.0), so the issuer is only what POIETIC_ISSUES_SSO_ISSUER and _JWKS_URL name. A JWKS
 * fetch that never answers is aborted, so the tracker answers 503 instead of hanging.
 */

import {
  AUD_PUBLIC,
  getRequestCaller,
  getVisitor,
  verifyIdentityToken,
  type IdentityClaims,
  type RequestCaller,
} from '@poietic-tech/auth';

export type SsoClaims = IdentityClaims;

/** What auth calls the tracker. A token that it makes for this app alone has the audience `poietic:app:issues`. */
const APP = 'issues';

export interface SsoVerifier {
  /**
   * For the cookie at sign-in. Claims, or null when the token is not genuine or not currently valid. Throws only when
   * no keys could be fetched.
   */
  verify(token: string): Promise<SsoClaims | null>;
  /**
   * Whoever the request's Authorization header vouches for: with an identity token as above, or with one that auth made
   * for this app. Null if it has no Bearer token, or not a genuine, current one. Never reads a cookie. Throws only
   * when no keys could be fetched.
   */
  callerOf(request: Request): Promise<RequestCaller | null>;
}

export function createSsoVerifier(opts: {
  jwksUrl: string;
  issuer: string;
  audience: string;
  fetchImpl?: typeof fetch;
  /** Abort a JWKS fetch after this many milliseconds (default 5000). */
  fetchTimeoutMs?: number;
}): SsoVerifier {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.fetchTimeoutMs ?? 5000;
  const timedFetch: typeof fetch = (input, init) =>
    fetchImpl(input, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  return {
    verify: (token) =>
      verifyIdentityToken(token, opts.jwksUrl, {
        issuer: opts.issuer,
        audience: opts.audience,
        fetchImpl: timedFetch,
      }),
    async callerOf(request) {
      const authorization = request.headers.get('authorization');
      // The package falls back to auth's cookie, if there is no Bearer. It gets the header alone, so it can't.
      if (!authorization || !/^Bearer\s/i.test(authorization)) return null;
      const bearer = new Request(request.url, { headers: { authorization } });
      const issuer = { issuer: opts.issuer, jwksUrl: opts.jwksUrl, fetchImpl: timedFetch };
      const caller = await getRequestCaller(bearer, {
        ...issuer,
        app: APP,
        acceptTodaysAgents: true,
      });
      if (opts.audience === AUD_PUBLIC) return caller;
      // It reads identity tokens for auth's own audience only. This tracker takes those for another one, and no others.
      if (caller?.type === 'delegated' || caller?.type === 'service') return caller;
      const visitor = await getVisitor(bearer, { ...issuer, audience: opts.audience });
      return visitor && { type: visitor.kind === 'agent' ? 'todays-agent' : 'person', visitor };
    },
  };
}
