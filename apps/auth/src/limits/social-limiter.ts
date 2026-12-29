// The two per-IP budgets of POST /sign-in/social (#466, S6), on
// `auth.rate_limit`, like email-limiter.ts, so every instance shares them:
//
// - every request (SIGN_IN_SOCIAL_PER_IP), counted at apps/auth's edge, so a
//   request apps/auth itself refuses counts as much as one Better Auth answers;
// - refusals (SIGN_IN_SOCIAL_REFUSED_PER_IP): only a final 4xx other than 429,
//   counted atomically as the refusal is answered. One that takes the count
//   past the limit is answered 429 instead, so concurrent refusals cannot pass
//   it.
//
// The IP is the person's: apps/api's layer never calls this path (packages/auth
// limits.ts). Keyed by `ipBucket`, the grouping better-auth's own limiter uses.
// With no usable X-Real-IP (outside production only; production answers 400
// first) every request shares one `no-ip` bucket, as better-auth's own fallback
// does.
import { consumeWindow, limits, peekWindow, type Db } from '@ansari/auth';

import { ipBucket, singleIp } from '../middleware/client-ip';

export const SOCIAL_REFUSAL_PATH = '/sign-in/social:refused';
export const SOCIAL_REQUEST_PATH = '/sign-in/social:all';

const keyFor = (path: string) => (ip: string | null) => `ip:${ip ? ipBucket(ip) : 'no-ip'}|${path}`;
export const socialRefusalKey = keyFor(SOCIAL_REFUSAL_PATH);
export const socialRequestKey = keyFor(SOCIAL_REQUEST_PATH);

export type SocialLimiter = {
  /** Count this request; seconds to wait when it is over the all-requests ceiling, else null. */
  request: (realIp: unknown) => Promise<number | null>;
  /** Seconds to wait when this IP's refusals are already at the limit, else null. Counts nothing. */
  blocked: (realIp: unknown) => Promise<number | null>;
  /** Count one refusal; seconds to wait when it is over the limit (answer 429 instead), else null. */
  refuse: (realIp: unknown) => Promise<number | null>;
};

export function createSocialLimiter(db: Db, now: () => number = Date.now): SocialLimiter {
  const consume = async (key: string, rule: limits.LimitRule) => {
    const state = await consumeWindow(db, key, rule, now());
    return state.count > rule.max ? state.retryAfter : null;
  };
  return {
    request: (realIp) => consume(socialRequestKey(singleIp(realIp)), limits.SIGN_IN_SOCIAL_PER_IP),
    async blocked(realIp) {
      const rule = limits.SIGN_IN_SOCIAL_REFUSED_PER_IP;
      const state = await peekWindow(db, socialRefusalKey(singleIp(realIp)), rule, now());
      return state.count >= rule.max ? state.retryAfter : null;
    },
    refuse: (realIp) => consume(socialRefusalKey(singleIp(realIp)), limits.SIGN_IN_SOCIAL_REFUSED_PER_IP),
  };
}
