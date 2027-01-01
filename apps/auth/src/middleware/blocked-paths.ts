// Refuses the admin plugin's HTTP surface, the api-key plugin's surface (spec 329),
// the two profile-changing routes and change-password (spec 300, Hosting and token
// model), every routed endpoint no Ansari client calls (#467), and the one-time-code
// plugin's routes, all but the verify route while verification is required (#483),
// before Better Auth sees the request.
//
// `disabledPaths` in createAuth() covers the same routes, but better-auth
// matches it against the exact normalized path only (better-auth 1.7.29
// dist/api/index.mjs:169-171).
// This middleware canonicalizes first, so case, trailing-slash, percent-encoded,
// backslash, doubled-slash and dot-segment variants all get the one block
// response: 404 with an empty body.
import { posix } from 'node:path';

import { ADMIN_PATHS, API_KEY_PATHS, blockedAuthPaths, UNUSED_AUTH_ROUTE_PREFIXES } from '@ansari/auth';
import type { NextFunction, Request, Response } from 'express';

const ADMIN_PREFIX = '/api/auth/admin';
// The api-key plugin's whole surface (spec 329): keys are only ever created,
// listed or changed by apps/auth's operator script, so every path under the
// prefix is refused, including any endpoint a future plugin version adds.
const API_KEY_PREFIX = '/api/auth/api-key';
const PREFIXES = [ADMIN_PREFIX, API_KEY_PREFIX];
// The unused parametric routes (#467): every path under `/api/auth/callback/` and
// `/api/auth/reset-password/`. The prefix ends in a slash, so the bare
// `/api/auth/reset-password` (used) is not under it.
const UNDER = UNUSED_AUTH_ROUTE_PREFIXES.map((prefix) => `/api/auth${prefix}`);

/** An absolute-form request target (`GET http://host/api/auth/...`). */
export const ABSOLUTE_FORM = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i;

/** Decode repeatedly so `%2561dmin` cannot survive as `%61dmin`. */
const MAX_DECODE_PASSES = 4;

/**
 * The path as a request router could end up seeing it: any `scheme://authority`
 * of an absolute-form target removed, decoded, backslashes as
 * slashes (the WHATWG URL parser does that), doubled slashes collapsed, dot
 * segments resolved, lowercased, no trailing slash. `null` when the encoding is
 * malformed.
 */
export function canonicalPath(rawUrl: string): string | null {
  // An absolute-form target names the path after its authority; keep only that.
  let path = rawUrl.replace(ABSOLUTE_FORM, '').split(/[?#]/, 1)[0] ?? '';
  for (let pass = 0; pass < MAX_DECODE_PASSES; pass++) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(path);
    } catch {
      return null;
    }
    if (decoded === path) break;
    path = decoded;
  }
  path = path.replace(/\\/g, '/').replace(/\/{2,}/g, '/');
  path = posix.normalize(path.startsWith('/') ? path : `/${path}`).toLowerCase();
  return path.length > 1 ? path.replace(/\/+$/, '') : path;
}

/** Whether a request target is refused, by whether verification is required (#483). */
export function createBlockedPathCheck(emailVerificationRequired: boolean): (rawUrl: string) => boolean {
  // Every blocked route that is not under a prefix, from the one list createAuth()
  // also passes to `disabledPaths`, so the two cannot drift apart.
  const exact = new Set(
    blockedAuthPaths(emailVerificationRequired)
      .filter((path) => !ADMIN_PATHS.includes(path) && !API_KEY_PATHS.includes(path))
      .map((path) => `/api/auth${path}`)
  );
  return (rawUrl) => {
    const path = canonicalPath(rawUrl);
    // Malformed encoding is refused rather than passed through undecided.
    if (path === null) return true;
    return (
      PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`)) ||
      UNDER.some((prefix) => path.startsWith(prefix)) ||
      exact.has(path)
    );
  };
}

export function blockedPaths(emailVerificationRequired: boolean) {
  const isBlockedPath = createBlockedPathCheck(emailVerificationRequired);
  return (req: Request, res: Response, next: NextFunction): void => {
    if (isBlockedPath(req.originalUrl)) {
      res.status(404).end();
      return;
    }
    next();
  };
}
