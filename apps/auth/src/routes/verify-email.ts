// A guard in front of Better Auth's POST /api/auth/email-otp/verify-email
// (#483), which opens only while verification is required; blockedPaths, ahead
// of this, refuses it otherwise.
//
// 1. One spelling, as for /sign-in/social: any other target that means the
//    route, a query included, is the empty 404. Opening the route took its
//    variants out of blockedPaths' refusal.
// 2. No caller's session: the request's `Cookie` and `Authorization` are
//    dropped. Better Auth looks the session up after it has marked the address
//    (better-auth 1.7.29 dist/plugins/email-otp/routes.mjs:314-324) and may then
//    set or clear a cookie. A verification signs nobody in, and nobody out.
import { VERIFY_EMAIL_PATH } from '@ansari/auth';
import type { NextFunction, Request, Response } from 'express';

import { canonicalPath } from '../middleware/blocked-paths';

export const VERIFY_EMAIL_ROUTE = `/api/auth${VERIFY_EMAIL_PATH}`;

export function verifyEmailGuard(req: Request, res: Response, next: NextFunction): void {
  if (canonicalPath(req.originalUrl) !== VERIFY_EMAIL_ROUTE) return next();
  if (req.originalUrl !== VERIFY_EMAIL_ROUTE) {
    res.status(404).end();
    return;
  }
  delete req.headers.cookie;
  delete req.headers.authorization;
  next();
}
