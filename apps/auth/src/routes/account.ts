// The account endpoints (spec 300, "Two databases" rules 2, 5, 6 and 8, owner
// amendment 2026-10-17): the facts apps/api needs about a user, asked with
// that user's OWN JWT, on the public listener like any other client. There is
// no shared credential and no id in the path: the user is always the token's
// `sub`, so no caller can ask about anyone else.
//
//   GET    /api/account/me               live sid; {id, email, first_name, last_name, registered_via, role, banned, apple_linked}
//   POST   /api/account/revoke-sessions  live sid; 204, every session of the user (legacy logout)
//   DELETE /api/account                  204; the user already gone is 204 too, else live sid
//   POST   /api/account/apple/revoke     S10 (#466): disconnect the caller's own Apple identity
//                                        before deletion; 404 when revocation is off
//
// Only those exact spellings answer (#466). Express mounts the router without
// case and its routes accept a trailing slash, so `/api/account/ME` and
// `/api/account/me/` answered 200 before; accountSpellings answers every other
// spelling under the path with the same empty 404 as an unknown path.
//
// Every request first needs a JWT this service issued (EdDSA, iss, aud, exp,
// sub, sid; 401 otherwise, with no database write), then one per-user budget
// per endpoint (ACCOUNT_ENDPOINT). "Live sid" means the token's session still
// exists: sign-out, revocation, a password reset and deletion all end it, so
// the token stops working here at once, not when it expires.
//
// Mounted outside Better Auth's handler path, so the router's per-IP limits
// never apply: apps/api calls these with its own egress IP.
import { APPLE_JWKS_URL, consumeWindow, getEnv, JwksCache, limits, users, type Auth, type Db } from '@ansari/auth';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { createLocalJWKSet, errors, jwtVerify, type JWTVerifyGetKey } from 'jose';

import type { ServiceDeps } from '../app';
import { createAppleRevokeAlerts } from '../alerts';
import { APPLE_WEB_REDIRECT_PATH, revokeAppleIdentity } from '../apple/client';
import type { AppleRevocation } from '../apple/revocation-config';
import { ABSOLUTE_FORM, canonicalPath } from '../middleware/blocked-paths';
import { boundedBody, destroyUnreadOnFinish, isJsonMediaType } from '../http/body';

export const ACCOUNT_PATH = '/api/account';

/** The token algorithm createAuth() signs with; nothing else is accepted. */
const JWT_ALGORITHMS = ['EdDSA'];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The only spellings the account router answers; the query string aside, byte for byte. */
export const ACCOUNT_SPELLINGS: ReadonlySet<string> = new Set([
  ACCOUNT_PATH,
  `${ACCOUNT_PATH}/me`,
  `${ACCOUNT_PATH}/revoke-sessions`,
  `${ACCOUNT_PATH}/apple/revoke`,
]);

/**
 * The empty 404 for any request that canonicalizes to a path under
 * ACCOUNT_PATH but is not spelled exactly as one of ACCOUNT_SPELLINGS: case,
 * a trailing slash, percent-encoding, backslashes, doubled slashes, dot
 * segments and an absolute-form target all stop here, before any token is
 * read or any budget spent. A target whose encoding is malformed cannot be
 * canonicalized; it is refused here too when its raw path begins with
 * ACCOUNT_PATH in any case, so this guard does not depend on blockedPaths
 * running first.
 */
export function accountSpellings(req: Request, res: Response, next: NextFunction): void {
  const path = canonicalPath(req.originalUrl);
  const underAccount =
    path === null
      ? req.originalUrl.replace(ABSOLUTE_FORM, '').toLowerCase().startsWith(ACCOUNT_PATH)
      : path === ACCOUNT_PATH || path.startsWith(`${ACCOUNT_PATH}/`);
  if (underAccount && !ACCOUNT_SPELLINGS.has(req.originalUrl.split('?', 1)[0] ?? '')) {
    res.status(404).end();
    return;
  }
  next();
}

export const accountLimitKey = (sub: string, endpoint: string) =>
  `sub:${sub}|${ACCOUNT_PATH}/${endpoint}`;

export type TokenSubject = { sub: string; sid: string };

/** `{name, code}` only: a driver error's message can carry query parameters. */
function errorMeta(err: unknown): { name: string; code?: unknown } {
  if (!(err instanceof Error)) return { name: 'unknown' };
  const own = (err as { code?: unknown }).code;
  const cause = (err.cause as { code?: unknown } | undefined)?.code;
  return { name: err.name, code: own ?? cause };
}

function bearerOf(req: Request): string | null {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return null;
  const match = /^Bearer ([^\s]+)$/.exec(header);
  return match?.[1] ?? null;
}

/** At most one key-set read per this interval, however many unknown `kid`s arrive. */
export const KEY_SET_MIN_REFRESH_MS = 60_000;
/** A cached key set is re-read after this long, so a removed key stops verifying. */
export const KEY_SET_MAX_AGE_MS = 600_000;

type KeySet = { get: JWTVerifyGetKey; readAt: number };
const keySets = new WeakMap<Auth, KeySet>();
const cachedAuths = new Set<Auth>();

/** Test-only: forget every cached key set, so the next verification reads the table. */
export function resetAccountKeySets(): void {
  for (const auth of cachedAuths) keySets.delete(auth);
  cachedAuths.clear();
}

/**
 * The service's own key set, read from the jwks table at most once per
 * KEY_SET_MIN_REFRESH_MS and kept for KEY_SET_MAX_AGE_MS, so a flood of garbage
 * tokens costs CPU, never a database read (security review, batch 4, C).
 */
async function keySet(auth: Auth, now: number, force = false): Promise<KeySet> {
  const cached = keySets.get(auth);
  const stale = !cached || now - cached.readAt >= KEY_SET_MAX_AGE_MS;
  const mayRefresh = !cached || now - cached.readAt >= KEY_SET_MIN_REFRESH_MS;
  if (cached && !stale && !(force && mayRefresh)) return cached;
  const fresh = { get: createLocalJWKSet(await auth.api.getJwks()), readAt: now };
  keySets.set(auth, fresh);
  cachedAuths.add(auth);
  return fresh;
}

/**
 * The subject and session of a JWT this service issued, verified against its
 * own JWKS with the algorithm, issuer, audience and expiry pinned; null when
 * it is anything else. An unknown `kid` re-reads the key set (at most once per
 * KEY_SET_MIN_REFRESH_MS) and tries once more. Reading the key set is outside
 * the try: a database failure there is an outage (500, which apps/api reads as
 * unavailable), never "this token is bad" (401, which apps/api reads as
 * refused).
 */
export async function verifySubjectToken(auth: Auth, token: string): Promise<TokenSubject | null> {
  const now = Date.now();
  let keys = await keySet(auth, now);
  let subject = await verifyWith(keys.get, token);
  if (subject === UNKNOWN_KID) {
    const refreshed = await keySet(auth, now, true);
    if (refreshed !== keys) {
      keys = refreshed;
      subject = await verifyWith(keys.get, token);
    }
  }
  return subject === UNKNOWN_KID ? null : subject;
}

const UNKNOWN_KID = Symbol('unknown kid');

async function verifyWith(
  jwks: JWTVerifyGetKey,
  token: string
): Promise<TokenSubject | null | typeof UNKNOWN_KID> {
  const env = getEnv();
  try {
    const { payload } = await jwtVerify(token, jwks, {
      algorithms: JWT_ALGORITHMS,
      issuer: env.AUTH_JWT_ISSUER,
      audience: env.AUTH_JWT_AUDIENCE,
      requiredClaims: ['exp', 'sub', 'sid'],
    });
    const { sub, sid } = payload;
    if (typeof sub !== 'string' || typeof sid !== 'string') return null;
    if (!UUID.test(sub) || !UUID.test(sid)) return null;
    return { sub, sid };
  } catch (err) {
    return err instanceof errors.JWKSNoMatchingKey ? UNKNOWN_KID : null;
  }
}

type Handler = (subject: TokenSubject, res: Response, req: Request) => Promise<void>;

/** The token, then the subject's budget for `name`, then the handler; an error logs `{name, code}` only. */
function endpoint(auth: Auth, db: Db, name: string, handler: Handler) {
  return async (req: Request, res: Response) => {
    try {
      const token = bearerOf(req);
      const subject = token ? await verifySubjectToken(auth, token) : null;
      if (!subject) {
        res.status(401).json({ message: 'Unauthorized' });
        return;
      }
      const rule = limits.ACCOUNT_ENDPOINT;
      const { count, retryAfter } = await consumeWindow(db, accountLimitKey(subject.sub, name), rule);
      if (count > rule.max) {
        res.status(429).set('X-Retry-After', String(retryAfter)).json({ message: 'Too many requests' });
        return;
      }
      await handler(subject, res, req);
    } catch (err) {
      console.error(`account ${name} failed:`, errorMeta(err));
      if (!res.headersSent) res.status(500).json({ message: 'Internal error' });
    }
  };
}

/** 401 unless the token's session is still live; true when the caller may go on. */
async function requireLiveSession(db: Db, { sub, sid }: TokenSubject, res: Response) {
  if (await users.isSessionLive(db, sid, sub)) return true;
  res.status(401).json({ message: 'Unauthorized' });
  return false;
}

/** S10's dependencies; revocation is off when `apple` is null or absent. */
export type AccountRouterOptions = {
  apple?: AppleRevocation | null;
  /** The web origins (CORS_ORIGIN); a web revoke's Origin must be one of them. */
  corsOrigins?: readonly string[];
  /** Apple's endpoints, its key set included; the real fetch by default. */
  fetch?: typeof fetch;
  /** The `apple-revoke-failed` alert; the real one by default. */
  appleAlert?: (stage: 'token' | 'revoke', appleStatus: number) => void;
  now?: () => number;
};

/** The one answer for every refused revoke body, a missing or untrusted web Origin included. */
export const APPLE_REVOKE_INVALID = { code: 'INVALID_REQUEST' } as const;
/** The caller's own account has no Apple identity. */
export const APPLE_NOT_LINKED = { code: 'APPLE_NOT_LINKED' } as const;
export const APPLE_ID_MISMATCH = { code: 'APPLE_ID_MISMATCH' } as const;
export const APPLE_UNAVAILABLE = { code: 'APPLE_UNAVAILABLE' } as const;

type RevokeBody = { code: string; client: 'ios' | 'web' };

function isRevokeBody(body: unknown): body is RevokeBody {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
  const keys = Object.keys(body);
  const { code, client } = body as Record<string, unknown>;
  return (
    keys.length === 2 &&
    keys.includes('code') &&
    keys.includes('client') &&
    typeof code === 'string' &&
    code.length > 0 &&
    code.length <= limits.APPLE_REVOKE_CODE_MAX_LENGTH &&
    (client === 'ios' || client === 'web')
  );
}

export function accountRouter({ auth, db }: ServiceDeps, options: AccountRouterOptions = {}): Router {
  const router = Router();
  const apple = options.apple ?? null;
  const corsOrigins = new Set(options.corsOrigins ?? []);
  const appleFetch = options.fetch ?? ((input, init) => fetch(input, init));
  const appleKeys = new JwksCache(APPLE_JWKS_URL, { fetch: appleFetch, now: options.now }, 'apple');
  const appleAlert = options.appleAlert ?? createAppleRevokeAlerts({ now: options.now });

  /** True when the caller's own account has an Apple identity and revocation is on. */
  const appleLinked = async (sub: string) => !!apple && (await users.findProviderAccountId(db, sub, 'apple')) !== null;

  router.get(
    '/me',
    endpoint(auth, db, 'me', async (subject, res) => {
      if (!(await requireLiveSession(db, subject, res))) return;
      const user = await users.findUserById(db, subject.sub);
      if (!user) {
        res.status(404).end();
        return;
      }
      res.json({
        id: user.id,
        email: user.email,
        first_name: user.firstName,
        last_name: user.lastName,
        registered_via: user.registeredVia,
        role: user.role,
        banned: users.isBanned(user),
        // S10: true only when revocation is on and this account has an Apple
        // identity; it says nothing about any other way the account signs in.
        apple_linked: await appleLinked(subject.sub),
      });
    })
  );

  // Legacy logout (G-3): the legacy client sends only its JWT, and logout must
  // end every session of the user, as it does today.
  router.post(
    '/revoke-sessions',
    endpoint(auth, db, 'revoke-sessions', async (subject, res) => {
      if (!(await requireLiveSession(db, subject, res))) return;
      const { internalAdapter } = await auth.$context;
      await internalAdapter.deleteUserSessions(subject.sub);
      res.status(204).end();
    })
  );

  // S10 (#466): disconnect the caller's own Apple identity, before deletion.
  // Off → the empty 404, before anything else. Then the token, the endpoint
  // budget and the 5-an-hour budget, the live session, the bounded body,
  // for web the page's Origin, and the caller's own Apple identity: only then
  // anything outbound. 204 revoked; 409 another Apple ID (nothing revoked);
  // 502 Apple unreachable, refusing or not verifiable (nothing revoked unless
  // the revoke itself was the failing call), with the alert.
  router.post('/apple/revoke', (req, res, next) => {
    // Every answer on this path, whatever refused it and whether or not the
    // body was read, ends a body still streaming: the connection is destroyed
    // once the answer is out, so an endless upload cannot hold it.
    destroyUnreadOnFinish(req, res);
    if (!apple) {
      res.status(404).end();
      return;
    }
    next();
  });
  router.post(
    '/apple/revoke',
    endpoint(auth, db, 'apple-revoke', async (subject, res, req) => {
      if (!apple) {
        res.status(404).end();
        return;
      }
      const rule = limits.APPLE_REVOKE_PER_USER;
      const hourly = await consumeWindow(db, accountLimitKey(subject.sub, 'apple-revoke:hour'), rule, options.now?.());
      if (hourly.count > rule.max) {
        res.status(429).set('X-Retry-After', String(hourly.retryAfter)).json({ message: 'Too many requests' });
        return;
      }
      if (!(await requireLiveSession(db, subject, res))) return;

      const body = isJsonMediaType(req.headers['content-type'])
        ? await boundedBody(req, limits.APPLE_REVOKE_BODY_LIMIT)
        : undefined;
      if (!isRevokeBody(body)) {
        res.status(400).json(APPLE_REVOKE_INVALID);
        return;
      }

      // The client id is chosen here, never by the request; for web, the
      // redirect URI is the page's own origin, which must be one of ours.
      let clientId: string | undefined;
      let redirectUri: string | undefined;
      if (body.client === 'ios') {
        clientId = apple.bundleIds[0];
      } else {
        const origin = req.headers.origin;
        if (typeof origin !== 'string' || !corsOrigins.has(origin) || !apple.servicesId) {
          res.status(400).json(APPLE_REVOKE_INVALID);
          return;
        }
        clientId = apple.servicesId;
        redirectUri = `${origin}${APPLE_WEB_REDIRECT_PATH}`;
      }
      if (!clientId) {
        res.status(400).json(APPLE_REVOKE_INVALID);
        return;
      }

      const expectedSub = await users.findProviderAccountId(db, subject.sub, 'apple');
      if (expectedSub === null) {
        res.status(400).json(APPLE_NOT_LINKED);
        return;
      }

      const outcome = await revokeAppleIdentity({
        config: apple,
        clientId,
        redirectUri,
        code: body.code,
        expectedSub,
        fetch: appleFetch,
        appleKeys,
        now: options.now,
      });
      if (outcome.kind === 'revoked') {
        res.status(204).end();
      } else if (outcome.kind === 'mismatch') {
        res.status(409).json(APPLE_ID_MISMATCH);
      } else {
        appleAlert(outcome.stage, outcome.appleStatus);
        res.status(502).json(APPLE_UNAVAILABLE);
      }
    })
  );

  // better-auth's internal adapter deletes the sessions, the accounts and then
  // the user. `auth.api.deleteUser` is not used: it is disabled and enforces
  // freshAge. A user already gone is a 204 before the session check, because
  // the delete itself ends every session: a retry after a lost 204 carries a
  // dead sid and must still succeed. It answers only for the token's own sub.
  router.delete(
    '/',
    endpoint(auth, db, 'delete', async (subject, res) => {
      if (!(await users.findUserById(db, subject.sub))) {
        res.status(204).end();
        return;
      }
      if (!(await requireLiveSession(db, subject, res))) return;
      const { internalAdapter } = await auth.$context;
      await internalAdapter.deleteUser(subject.sub);
      res.status(204).end();
    })
  );

  return router;
}
