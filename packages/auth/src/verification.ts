// Email verification by one-time code (#483): better-auth's `emailOTP` plugin,
// and the callbacks around it. The plugin makes, stores, replaces, counts and
// checks the codes. This file says with which numbers, how a code is stored,
// and who is sent one.
import { createHmac } from 'node:crypto';

import { isGuestAddress } from '@ansari/types/guest-address';
import { emailOTP } from 'better-auth/plugins/email-otp';

import { sendCodeEmail } from './code-email';
import type { Db } from './db';
import type { Mailer } from './email';
import { isReservedAddress } from './reserved';
import { deleteSessions } from './users';

/** The one route of the plugin that answers over HTTP, and only while verification is required. */
export const VERIFY_EMAIL_PATH = '/email-otp/verify-email';

export const CODE_LENGTH = 6;
/** The library's own lifetime is 5 minutes. */
export const CODE_LIFETIME_SECONDS = 10 * 60;
/** Wrong tries a code survives; the next one ends it. */
export const CODE_ATTEMPTS = 3;

/**
 * What is stored for a code: its HMAC under the service's secret. There are
 * only a million codes, so a plain hash could be matched by trying them all.
 * The label keeps this use of the secret apart from every other.
 */
export function hashCode(secret: string, code: string): string {
  return createHmac('sha256', secret).update(`ansari-email-code:${code}`, 'utf8').digest('base64url');
}

/**
 * The plugin's options. Each is written out, the library's defaults included,
 * and pinned by tests/config/verification.test.ts.
 */
export function emailCodeOptions(secret: string, mailer: Mailer) {
  return {
    otpLength: CODE_LENGTH,
    expiresIn: CODE_LIFETIME_SECONDS,
    allowedAttempts: CODE_ATTEMPTS,
    storeOTP: { hash: async (code: string) => hashCode(secret, code) },
    // A new code each time, never the old one again.
    resendStrategy: 'rotate' as const,
    // No account is made by a code.
    disableSignUp: true,
    // Either of these would have the plugin send by itself, past the checks in
    // `createCodeRequest`.
    overrideDefaultEmailVerification: false,
    sendVerificationOnSignUp: false,
    async sendVerificationOTP({ email, otp, type }: { email: string; otp: string; type: string }): Promise<void> {
      // The plugin's other kinds have refused routes, and this mail would be wrong for them.
      if (type !== 'email-verification') return;
      sendCodeEmail(mailer, email, otp, CODE_LIFETIME_SECONDS / 60);
    },
  };
}

/** The plugin, to read its routes and its error codes from; it serves nothing. */
const PLUGIN = emailOTP(emailCodeOptions('', async () => undefined));

/** The plugin's own refusals, which the bound on an address's tries answers with too. */
export const { TOO_MANY_ATTEMPTS, INVALID_OTP, OTP_EXPIRED } = PLUGIN.$ERROR_CODES;

/** The plugin's endpoints, those without a route included. */
const CODE_ENDPOINTS = Object.values(PLUGIN.endpoints) as { path?: string }[];

export const EMAIL_CODE_ENDPOINT_COUNT = CODE_ENDPOINTS.length;
/** The plugin's routed paths, read from it: one that a later version adds is refused until it is opened here. */
export const EMAIL_CODE_PATHS: readonly string[] = CODE_ENDPOINTS.flatMap(({ path }) => (path ? [path] : []));

type CodeReader = { findVerificationValue: (identifier: string) => Promise<{ expiresAt: Date } | null | undefined> };

/**
 * Whether a code is on record for an address as a request spells it. The look is
 * the one the plugin's own check begins with, under the plugin's identifier and
 * by its rule for the time (better-auth 1.7.29 dist/plugins/email-otp/
 * routes.mjs:728-729). It deletes an expired code, so a second look finds none:
 * whoever is told `expired` must answer it.
 */
export async function findCode(reader: CodeReader, email: string): Promise<'live' | 'expired' | 'none'> {
  const found = await reader.findVerificationValue(`email-verification-otp-${email.toLowerCase()}`);
  if (!found) return 'none';
  return found.expiresAt < new Date() ? 'expired' : 'live';
}

type CodeRecipient = { email: string; emailVerified: boolean };

export type CodeRequestDeps = {
  /** Issues a code for the address and mails it: the plugin's own function, in process. */
  issue: (email: string) => Promise<unknown>;
  /** The limits (apps/auth). A refusal issues nothing, so a live code goes on working. */
  mayIssueCode?: (email: string, request: Request | undefined) => Promise<boolean>;
};

/**
 * better-auth's `sendVerificationEmail`, called at a sign-up and at a sign-in
 * with the right password. It is handed a link that would verify the address,
 * and drops it: no link is ever mailed.
 */
export function createCodeRequest({ issue, mayIssueCode }: CodeRequestDeps) {
  return async ({ user }: { user: CodeRecipient }, request?: Request): Promise<void> => {
    if (user.emailVerified || isGuestAddress(user.email) || isReservedAddress(user.email)) return;
    if (mayIssueCode && !(await mayIssueCode(user.email, request))) return;
    await issue(user.email);
  };
}

/**
 * better-auth's `beforeEmailVerification`: runs once the code is accepted and
 * before the address is marked. Whoever registered the address first may hold a
 * session, which must not live on inside a proven account. If the sessions
 * cannot be ended, this throws and the address stays unproven.
 *
 * An account that is already verified loses nothing: its owner may have reset
 * the password, signed in, and then typed a code that was still live.
 */
export function endSessionsBeforeMark(db: Db) {
  return async (user: { id: string; emailVerified: boolean }): Promise<void> => {
    if (user.emailVerified) return;
    await deleteSessions(db, user.id);
  };
}
