// POST /api/auth/sign-in/social, answered by apps/auth itself (#466) so it sees
// every final answer. Mounted before Better Auth's router for every request
// whose canonical path is the route, whatever its spelling or method. In order:
//
// 0. A CORS preflight (OPTIONS) from an origin corsFor did not answer: an
//    empty 204, no allow headers, never counted.
// 1. Limits (S6): every request counts against SIGN_IN_SOCIAL_PER_IP here, at
//    the edge; an IP whose refusals are at SIGN_IN_SOCIAL_REFUSED_PER_IP gets
//    429. Each refusal below is counted atomically as it is answered, and one
//    over the limit is answered 429 instead.
// 2. One spelling (S1): a raw path (query aside) other than the exact string
//    is the empty 404. Leaving the block list took the route out of
//    blockedPaths' variant refusal; this keeps that cover, so a variant never
//    reaches the route under another spelling and skips S2 or the limits.
// 3. Shape (S2, the part decided on headers and URL alone; POST only, any
//    other method is Better Auth's to refuse): the media type is
//    application/json, any case, with no parameter or charset=utf-8 only, and
//    the query carries nothing but one optional `src`. The body is checked by
//    packages/auth's before hook.
// 4. Better Auth, through a catching handler shaped like #470's `authHandler`
//    (PR #477), so the swap to its export is one line.
// 5. What leaves: any 3xx or 5xx, and the loser of two simultaneous first
//    sign-ins (below), becomes 503 with the fixed body, no Location, no
//    Set-Cookie. No redirect can leave the path; the app says "Couldn't reach
//    Ansari", and trying again is right.
// 6. Counting: only a final 4xx other than 429 is a refusal. A 2xx, the 503s
//    and any 429 never count, so an outage cannot lock out a carrier's shared
//    address.
//
// Until #470 lands, a failing database write inside Better Auth is still
// printed raw by better-call before this handler sees the 500 (better-call
// 1.4.6 router.mjs:94); the answer here is the 503 all the same.
import { INVALID_SOCIAL_REQUEST, isSocialSignInBody, limits, type Auth, type Db } from '@ansari/auth';
import { toNodeHandler } from 'better-auth/node';
import type { NextFunction, Request, Response } from 'express';

import { createSocialLimiter } from '../limits/social-limiter';
import { canonicalPath } from '../middleware/blocked-paths';
import { singleIp } from '../middleware/client-ip';

export const SOCIAL_SIGN_IN_PATH = '/api/auth/sign-in/social';

/** The one 503 body: a database outage, a key outage, a redirect, the race loser. */
export const SERVICE_UNAVAILABLE_BODY = { code: 'SERVICE_UNAVAILABLE' } as const;
/** The one S2 answer, shared with packages/auth's before hook. */
export const INVALID_REQUEST_BODY = INVALID_SOCIAL_REQUEST;

/**
 * better-auth 1.7.29's message when it cannot create the user, returned as
 * `{error}` by handleOAuthUserInfo and answered by the route as 401
 * OAUTH_LINK_ERROR (api/routes/sign-in.mjs:210-213). It has three sources in
 * dist/oauth2/link-account.mjs, and "try again" is right or harmless for each:
 * - :352, a non-API error while creating the user and account in one
 *   transaction. Either the unique email or (provider, account_id) was lost
 *   to a request that created them first (the race loser: trying again signs
 *   in to that account), or the database failed mid-insert (an outage: 503 is
 *   the truthful answer).
 * - :334, createUser returned null, which only a `user.create.before` hook
 *   returning false causes. Ansari's hook never does: it returns data or throws
 *   an APIError, which passes through at :349. Unreachable here.
 * - :359, no user after the branches, which 1.7.29's branches never leave.
 *   Unreachable here.
 * Pinned by tests/social-sign-in.test.ts, so a reworded message fails by name.
 */
export const UNABLE_TO_CREATE_USER = 'unable to create user';

/** `name: <where>` in logs and, after #470, the reporter's `where`. */
export const SOCIAL_SIGN_IN = 'social-sign-in';

/** #470's reporter signature (PR #477 server-errors.ts); a log-only stand-in until it lands. */
export type ReportServerError = (where: string, err: unknown) => void;

type FetchHandler = (request: globalThis.Request) => Promise<globalThis.Response>;

/** `{name, code}` only: a driver error's message can carry the email. */
function errorMeta(err: unknown): { name: string; code?: unknown } {
  if (!(err instanceof Error)) return { name: 'unknown' };
  const own = (err as { code?: unknown }).code;
  const cause = (err.cause as { code?: unknown } | undefined)?.code;
  return { name: err.name, code: own ?? cause };
}

/**
 * Shaped like #470's `authHandler(handle, report)`: a throw is logged
 * `{name, code}`, reported, and answered with an empty 500; an answer of 500
 * or more is logged by status and reported. Replaced by #470's export once it
 * merges.
 */
export function authHandler(handle: FetchHandler, report: ReportServerError): FetchHandler {
  return async (request) => {
    let response: globalThis.Response;
    try {
      response = await handle(request);
    } catch (err) {
      console.error(`${SOCIAL_SIGN_IN} failed:`, errorMeta(err));
      report(SOCIAL_SIGN_IN, err);
      return new globalThis.Response(null, { status: 500, statusText: 'Internal Server Error' });
    }
    if (response.status >= 500) {
      console.error(`${SOCIAL_SIGN_IN} answered ${response.status}`);
      report(SOCIAL_SIGN_IN, Object.assign(new Error(), { name: 'APIError', code: response.status }));
    }
    return response;
  };
}

const jsonResponse = (status: number, body: object, headers: Record<string, string> = {}) =>
  new globalThis.Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

/** The same body as Better Auth's own limiter. */
export const TOO_MANY_REQUESTS_BODY = { message: 'Too many requests. Please try again later.' } as const;

/** True for the race loser's answer exactly: 401, OAUTH_LINK_ERROR, that message, byte for byte. */
async function isRaceLoser(response: globalThis.Response): Promise<boolean> {
  if (response.status !== 401) return false;
  try {
    const body = (await response.clone().json()) as { code?: unknown; message?: unknown };
    return body.code === 'OAUTH_LINK_ERROR' && body.message === UNABLE_TO_CREATE_USER;
  } catch {
    return false;
  }
}

/** Step 5: what may leave the path. */
export async function finalAnswer(response: globalThis.Response): Promise<globalThis.Response> {
  if ((response.status >= 300 && response.status < 400) || response.status >= 500 || (await isRaceLoser(response))) {
    return jsonResponse(503, SERVICE_UNAVAILABLE_BODY);
  }
  return response;
}

/**
 * The body as JSON, read at most SIGN_IN_SOCIAL_BODY_LIMIT bytes; undefined
 * when it is larger (a declared length over the bound is refused before any
 * read; a stream is cut the moment it passes it, never drained), not JSON, or
 * the read fails. On success `req.body` holds it and the stream has ended, so
 * better-call's adapter re-serializes it for Better Auth (better-call 1.4.6
 * dist/adapters/node/request.mjs:38-40, :108-117). Express's own parser is not
 * used: past its limit it drains the rest of the request before it answers,
 * so a body that never ends would never be answered.
 */
export function boundedBody(req: Request, limit = limits.SIGN_IN_SOCIAL_BODY_LIMIT): Promise<unknown> {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > limit) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    const finish = (value: unknown) => {
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('error', onFail);
      req.off('aborted', onFail);
      resolve(value);
    };
    const onData = (chunk: Buffer) => {
      total += chunk.length;
      if (total > limit) {
        req.pause();
        finish(undefined);
        return;
      }
      chunks.push(chunk);
    };
    const onEnd = () => {
      try {
        const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        req.body = parsed;
        finish(parsed);
      } catch {
        finish(undefined);
      }
    };
    const onFail = () => finish(undefined);
    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onFail);
    req.on('aborted', onFail);
  });
}

const JSON_TYPE = /^application\/json\s*(?:;\s*charset\s*=\s*"?utf-8"?\s*)?$/i;

/** Step 3: true when the media type and query are what the app sends. */
export function admissibleRequest(req: Request): boolean {
  const type = req.headers['content-type'];
  if (typeof type !== 'string' || !JSON_TYPE.test(type.trim())) return false;
  const query = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?') + 1) : '';
  if (query === '') return true;
  const params = [...new URLSearchParams(query)];
  return params.length === 1 && params[0]?.[0] === 'src';
}

/**
 * Ahead of corsFor (which answers a trusted origin's preflight itself): an
 * OPTIONS whose canonical path is the route but whose spelling is not exact is
 * the empty 404, uncounted, like every other variant.
 */
export function socialPreflightSpelling(req: Request, res: Response, next: NextFunction): void {
  if (
    req.method === 'OPTIONS' &&
    canonicalPath(req.originalUrl) === SOCIAL_SIGN_IN_PATH &&
    (req.originalUrl.split('?', 1)[0] ?? '') !== SOCIAL_SIGN_IN_PATH
  ) {
    res.status(404).end();
    return;
  }
  next();
}

/** Better Auth's base path; the router slices it off before it matches (better-call 1.4.6 router.mjs:27-38). */
export const AUTH_BASE_PATH = '/api/auth';
const SOCIAL_ROUTE = SOCIAL_SIGN_IN_PATH.slice(AUTH_BASE_PATH.length);

/**
 * True when Better Auth's router could route this Request to `/sign-in/social`:
 * the pathname it computes (`new URL(request.url).pathname`, the base path
 * sliced off), as it is, or decoded, lower-cased and without trailing slashes.
 * The looser forms only ever add spellings of the same path, which the social
 * handler refuses anyway.
 */
export function routesToSocialSignIn(url: string): boolean {
  let path: string;
  try {
    const pathname = new URL(url).pathname;
    if (!pathname.toLowerCase().startsWith(`${AUTH_BASE_PATH}/`)) return false;
    path = pathname.slice(AUTH_BASE_PATH.length);
  } catch {
    return false;
  }
  if (path === SOCIAL_ROUTE) return true;
  let loose = path;
  try {
    loose = decodeURIComponent(path);
  } catch {
    // Undecodable: compare as it is.
  }
  return loose.toLowerCase().replace(/\/+$/, '') === SOCIAL_ROUTE;
}

/**
 * The general Better Auth handler, closed to `/sign-in/social` by construction
 * (architect, 2026-12-08). The only way into that route is socialSignIn above,
 * which matches by `canonicalPath`; whatever that and the router's own
 * normalizer ever disagree on, a request the general handler would route there
 * is the empty 404 instead. When #470 lands, this sits in front of its
 * authHandler.
 */
export function withoutSocialSignIn(handle: FetchHandler): FetchHandler {
  return async (request) =>
    routesToSocialSignIn(request.url) ? new globalThis.Response(null, { status: 404 }) : handle(request);
}

export type SocialSignInOptions = {
  /** Production refuses a request with no usable X-Real-IP (400), as for the router. */
  production: boolean;
  now?: () => number;
  report?: ReportServerError;
};

export function socialSignIn({ auth, db }: { auth: Auth; db: Db }, options: SocialSignInOptions) {
  const limiter = createSocialLimiter(db, options.now);
  const report: ReportServerError = options.report ?? (() => {});
  const guarded = authHandler((request) => auth.handler(request), report);

  return (req: Request, res: Response, next: NextFunction): void => {
    if (canonicalPath(req.originalUrl) !== SOCIAL_SIGN_IN_PATH) return next();
    // A CORS preflight is never a sign-in attempt. corsFor answers a trusted
    // origin's preflight itself; it passes an untrusted one on, which would
    // otherwise reach Better Auth's 404 and be counted. Answered here, empty,
    // with no allow headers (so the browser still refuses), and never counted.
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    const realIp = req.headers['x-real-ip'];

    const tooMany = (retryAfter: number) =>
      res.status(429).set('X-Retry-After', String(retryAfter)).json(TOO_MANY_REQUESTS_BODY);
    /** Answer a refusal, counted first; past the limit the answer is the 429. */
    const refuse = async (send: () => void) => {
      const over = await limiter.refuse(realIp);
      if (over === null) send();
      else tooMany(over);
    };

    const answer = async () => {
      if (options.production && !singleIp(realIp)) {
        res.status(400).json({ message: 'Client IP unavailable' });
        return;
      }
      const overCeiling = await limiter.request(realIp);
      if (overCeiling !== null) return tooMany(overCeiling);
      const blocked = await limiter.blocked(realIp);
      if (blocked !== null) return tooMany(blocked);
      if ((req.originalUrl.split('?', 1)[0] ?? '') !== SOCIAL_SIGN_IN_PATH) {
        return refuse(() => res.status(404).end());
      }
      // Another method goes on to Better Auth, which refuses it as it always has.
      if (req.method === 'POST' && !admissibleRequest(req)) {
        return refuse(() => res.status(400).json(INVALID_REQUEST_BODY));
      }
      // S2's body check runs here too, before Better Auth: its global origin
      // check reads `callbackURL` before any hook (better-auth 1.7.29
      // dist/api/index.mjs:164), so an extra key must be refused first. The
      // read is bounded.
      if (req.method === 'POST' && !isSocialSignInBody(await boundedBody(req))) {
        // The rest of an oversized body is never read: close the connection
        // once the answer is out.
        if (!req.readableEnded) {
          res.set('Connection', 'close');
          res.on('finish', () => req.destroy());
        }
        return refuse(() => res.status(400).json(INVALID_REQUEST_BODY));
      }
      await toNodeHandler(async (request: globalThis.Request) => {
        const raw = await guarded(request);
        if (raw.status >= 300 && raw.status < 400) {
          // Better Auth redirects to /error when the database fails at a
          // lookup: an outage like a 5xx, logged by status and reported.
          console.error(`${SOCIAL_SIGN_IN} answered ${raw.status}`);
          report(SOCIAL_SIGN_IN, Object.assign(new Error(), { name: 'APIError', code: raw.status }));
        }
        const response = await finalAnswer(raw);
        if (response.status >= 400 && response.status < 500 && response.status !== 429) {
          const over = await limiter.refuse(realIp);
          if (over !== null) return jsonResponse(429, TOO_MANY_REQUESTS_BODY, { 'X-Retry-After': String(over) });
        }
        return response;
      })(req, res);
    };

    answer().catch((err: unknown) => {
      // The limiter's database failing is an outage, never a refusal.
      console.error(`${SOCIAL_SIGN_IN} failed:`, errorMeta(err));
      report(SOCIAL_SIGN_IN, err);
      if (!res.headersSent) res.status(503).json(SERVICE_UNAVAILABLE_BODY);
    });
  };
}
