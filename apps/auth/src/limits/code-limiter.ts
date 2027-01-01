// The limits on one-time codes (#483), on `auth.rate_limit` like
// email-limiter.ts, so they survive a restart and hold across instances:
//
//   - `mayIssueCode`: whether a code may be made for an address now. Called
//     after the password was checked and before a code exists. A refusal is
//     silent: the caller's answer does not change, and a live code stays. A
//     limit that cannot be read throws, and better-auth then issues nothing.
//   - `countTry`: each try at the verify route on a live code, counted before
//     the code is checked, so that tries sent together cannot pass the bound
//     together. A try that finds no live code is answered here, as the library
//     would, and goes no further: so a try that is checked was always counted.
//   - `clearTries`: a completed password reset, the only way out of the bound.
//
// The per-IP limit on tries is the router's (VERIFY_EMAIL_PER_IP).
import {
  clearWindow,
  consumeWindow,
  expiredCode,
  findCode,
  invalidCode,
  limits,
  peekWindow,
  tooManyAttempts,
  type AuthHookContext,
  type Db,
} from '@ansari/auth';

import { sendCodeVolumeAlert, type CodeVolumeAlert } from '../alerts';
import { ipBucket, singleIp } from '../middleware/client-ip';
import { emailKey, globalKey } from './email-limiter';

export const codeMinuteKey = (email: string) => emailKey(email, 'code-minute');
export const codeHourKey = (email: string) => emailKey(email, 'code-hour');
export const codeDayKey = (email: string) => emailKey(email, 'code-day');
export const codeTriesKey = (email: string) => emailKey(email, 'code-tries');
/** With no usable X-Real-IP (outside production only), every request shares one bucket, as in social-limiter.ts. */
export const codeIpKey = (ip: string | null) => `ip:${ip ? ipBucket(ip) : 'no-ip'}|code`;
export const CODE_VOLUME_KEY = globalKey('code');

export type CodeLimiterOptions = {
  db: Db;
  alert?: (alert: CodeVolumeAlert) => void;
  /** Read at each call; the real clock by default. */
  now?: () => number;
};

export type CodeLimiter = {
  mayIssueCode: (email: string, request: Request | undefined) => Promise<boolean>;
  countTry: (ctx: AuthHookContext) => Promise<void>;
  clearTries: (user: { email: string }) => Promise<void>;
};

export function createCodeLimiter({
  db,
  alert = sendCodeVolumeAlert,
  now = () => Date.now(),
}: CodeLimiterOptions): CodeLimiter {
  async function mayIssueCode(email: string, request: Request | undefined): Promise<boolean> {
    const at = now();
    const ipKey = codeIpKey(singleIp(request?.headers.get('x-real-ip')));
    const count = async (key: string, rule: limits.LimitRule) => (await consumeWindow(db, key, rule, at)).count;
    const isFull = async (key: string, rule: limits.LimitRule) =>
      (await peekWindow(db, key, rule, at)).count >= rule.max;

    // Looked at without counting, so a request that is held back spends nothing.
    const full = await Promise.all([
      isFull(codeTriesKey(email), limits.CODE_TRIES_PER_EMAIL),
      isFull(codeDayKey(email), limits.CODE_PER_EMAIL_DAY),
      isFull(codeHourKey(email), limits.CODE_PER_EMAIL_HOUR),
      isFull(ipKey, limits.CODE_PER_IP),
    ]);
    if (full.includes(true)) return false;

    // One atomic count decides between requests for one address at the same
    // moment, so at most one a minute comes past here.
    if ((await count(codeMinuteKey(email), limits.CODE_PER_EMAIL_MINUTE)) > limits.CODE_PER_EMAIL_MINUTE.max) return false;
    // Two addresses may both have seen the last place of one IP free. The loser
    // keeps its hour and day, and has spent its minute.
    if ((await count(ipKey, limits.CODE_PER_IP)) > limits.CODE_PER_IP.max) return false;
    // Neither can pass its limit: the look above saw a place, and no other
    // request for this address has come past the minute since.
    await Promise.all([
      count(codeHourKey(email), limits.CODE_PER_EMAIL_HOUR),
      count(codeDayKey(email), limits.CODE_PER_EMAIL_DAY),
    ]);

    // Each count is handed out once, so exactly one request a window alerts.
    const { window, max } = limits.CODE_VOLUME_ALERT;
    if ((await count(CODE_VOLUME_KEY, limits.CODE_VOLUME_ALERT)) === max) alert({ codes: max, windowSeconds: window });
    return true;
  }

  return {
    mayIssueCode,
    async countTry(ctx) {
      const { email, otp } = (ctx.body ?? {}) as { email?: unknown; otp?: unknown };
      // Not a try: the plugin refuses such a body before it looks at a code.
      if (typeof email !== 'string' || typeof otp !== 'string') return;
      const key = codeTriesKey(email);
      const rule = limits.CODE_TRIES_PER_EMAIL;
      // First, so that at the bound the answer is the same with a live code and without.
      if ((await peekWindow(db, key, rule, now())).count >= rule.max) throw tooManyAttempts();
      // A wrong try takes the code off the table and puts it back, so a code not
      // found here may be there again a moment later. Passed on, this try could
      // then be checked without having been counted.
      const code = await findCode(ctx.context.internalAdapter, email);
      if (code === 'none') throw invalidCode();
      if (code === 'expired') throw expiredCode();
      if ((await consumeWindow(db, key, rule, now())).count > rule.max) throw tooManyAttempts();
    },
    clearTries: ({ email }) => clearWindow(db, codeTriesKey(email)),
  };
}
