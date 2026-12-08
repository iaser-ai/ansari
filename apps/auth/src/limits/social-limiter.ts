// The refusal budget for POST /sign-in/social (#466, S6): per client IP, only
// requests whose final answer was a 4xx other than 429. At the limit the path
// answers 429 for the rest of the window. Kept on `auth.rate_limit`, like
// email-limiter.ts, so every instance shares one budget.
//
// The IP is the person's: apps/api's layer never calls this path (packages/auth
// limits.ts, SIGN_IN_SOCIAL_PER_IP). Keyed by `ipBucket`, the grouping
// better-auth's own limiter uses. With no usable X-Real-IP (outside production
// only; production answers 400 first) every request shares one `no-ip` bucket,
// as better-auth's own fallback does.
import { consumeWindow, limits, peekWindow, type Db } from '@ansari/auth';

import { ipBucket, singleIp } from '../middleware/client-ip';

export const SOCIAL_REFUSAL_PATH = '/sign-in/social:refused';

export function socialRefusalKey(ip: string | null): string {
  return `ip:${ip ? ipBucket(ip) : 'no-ip'}|${SOCIAL_REFUSAL_PATH}`;
}

export type SocialLimiter = {
  /** Seconds until the window ends when this IP's refusals are at the limit; null otherwise. */
  blocked: (realIp: unknown) => Promise<number | null>;
  /** Count one refusal for this IP. */
  record: (realIp: unknown) => Promise<void>;
};

export function createSocialLimiter(db: Db, now: () => number = Date.now): SocialLimiter {
  const rule = limits.SIGN_IN_SOCIAL_REFUSED_PER_IP;
  return {
    async blocked(realIp) {
      const state = await peekWindow(db, socialRefusalKey(singleIp(realIp)), rule, now());
      return state.count >= rule.max ? state.retryAfter : null;
    },
    async record(realIp) {
      await consumeWindow(db, socialRefusalKey(singleIp(realIp)), rule, now());
    },
  };
}
