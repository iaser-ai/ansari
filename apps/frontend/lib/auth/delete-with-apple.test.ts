import { describe, expect, it, vi } from 'vitest';

import type { AppleRevokeAnswer } from './api';
import { deleteWithApple, RETRY_OFFER_MAX_SECONDS, type DeleteWithAppleDeps } from './delete-with-apple';
import { AccountDeleteNotSentError, AccountSessionEndedError } from './errors';

/**
 * Deletion with Apple (#466, spec section 5): one row per answer, as the
 * spec's test table asks: 204, 400, 401, 404, 409, 429, 502, another 5xx,
 * an unlisted 4xx and no answer. Plus a cancel, an unavailable sheet, and
 * the cases that delete exactly as today.
 */

function deps(overrides: Partial<DeleteWithAppleDeps> = {}, answer: AppleRevokeAnswer = { kind: 'revoked' }) {
  const order: string[] = [];
  const d: DeleteWithAppleDeps = {
    appleLinked: 'linked',
    client: 'ios',
    requestCode: vi.fn(async () => {
      order.push('code');
      return { kind: 'code' as const, code: 'apple-code' };
    }),
    freshJwt: vi.fn(async () => {
      order.push('jwt');
      return 'fresh-jwt';
    }),
    revoke: vi.fn(async () => {
      order.push('revoke');
      return answer;
    }),
    deleteAccount: vi.fn(async () => {
      order.push('delete');
    }),
    checkSession: vi.fn(async () => {
      order.push('check');
    }),
    onRevoked: vi.fn(() => {
      order.push('revoked');
    }),
    ...overrides,
  };
  return { d, order };
}

const answered = (status: number, extra: Partial<Extract<AppleRevokeAnswer, { kind: 'answered' }>> = {}): AppleRevokeAnswer => ({
  kind: 'answered',
  status,
  ...extra,
});

describe('each revoke answer has a rule', () => {
  it('204: revoked, then the existing delete, in that order, with the fresh JWT and this platform', async () => {
    const { d, order } = deps();
    expect(await deleteWithApple(d)).toEqual({ kind: 'deleted' });
    expect(order).toEqual(['code', 'jwt', 'revoke', 'revoked', 'delete']);
    expect(d.revoke).toHaveBeenCalledWith('fresh-jwt', 'apple-code', 'ios');
  });

  it.each([
    ['400 (a web origin it cannot trust, or an iOS request it cannot use)', answered(400)],
    ['404 (revocation turned off since the page opened)', answered(404)],
    ['502 (Apple unreachable or refusing)', answered(502)],
    ['another 5xx', answered(503)],
    ['an unlisted 4xx (403)', answered(403)],
    ['an unlisted 4xx (413)', answered(413)],
    ['no answer at all', { kind: 'no-answer' } as AppleRevokeAnswer],
  ])('%s: deletes as today, Apple not marked as disconnected', async (_label, answer) => {
    const { d, order } = deps({}, answer);
    expect(await deleteWithApple(d)).toEqual({ kind: 'deleted' });
    expect(order).toEqual(['code', 'jwt', 'revoke', 'delete']);
  });

  it('401: the session-ended path; nothing is deleted', async () => {
    const { d, order } = deps({}, answered(401));
    await expect(deleteWithApple(d)).rejects.toBeInstanceOf(AccountSessionEndedError);
    expect(order).toEqual(['code', 'jwt', 'revoke', 'check']);
    expect(d.deleteAccount).not.toHaveBeenCalled();
  });

  it('401 when the session check itself fails: still the session-ended path, nothing deleted', async () => {
    const { d } = deps({ checkSession: vi.fn(async () => Promise.reject(new Error('offline'))) }, answered(401));
    await expect(deleteWithApple(d)).rejects.toBeInstanceOf(AccountSessionEndedError);
    expect(d.deleteAccount).not.toHaveBeenCalled();
  });

  it('409 APPLE_ID_MISMATCH: nothing deleted; try again, or delete without disconnecting', async () => {
    const { d } = deps({}, answered(409, { code: 'APPLE_ID_MISMATCH' }));
    expect(await deleteWithApple(d)).toEqual({ kind: 'choose', reason: 'mismatch', canRetry: true });
    expect(d.deleteAccount).not.toHaveBeenCalled();
  });

  it.each([
    ['no code', answered(409)],
    ['another code', answered(409, { code: 'CONFLICT' })],
  ])('a 409 with %s is a status with no rule of its own: deleted', async (_label, answer) => {
    const { d } = deps({}, answer);
    expect(await deleteWithApple(d)).toEqual({ kind: 'deleted' });
    expect(d.onRevoked).not.toHaveBeenCalled();
  });

  it('an unexpected 2xx (200) is not a revocation: deleted, Apple not marked as disconnected', async () => {
    const { d, order } = deps({}, answered(200));
    expect(await deleteWithApple(d)).toEqual({ kind: 'deleted' });
    expect(order).toEqual(['code', 'jwt', 'revoke', 'delete']);
  });

  it.each([
    ['no X-Retry-After', undefined, true],
    [`X-Retry-After of ${RETRY_OFFER_MAX_SECONDS} s`, RETRY_OFFER_MAX_SECONDS, true],
    [`X-Retry-After of ${RETRY_OFFER_MAX_SECONDS + 1} s`, RETRY_OFFER_MAX_SECONDS + 1, false],
    ['X-Retry-After of an hour', 3600, false],
  ])('429 with %s: nothing deleted; "try again" offered: %s', async (_label, retryAfterSeconds, canRetry) => {
    const { d } = deps({}, answered(429, retryAfterSeconds === undefined ? {} : { retryAfterSeconds }));
    expect(await deleteWithApple(d)).toEqual({ kind: 'choose', reason: 'rate-limited', canRetry });
    expect(d.deleteAccount).not.toHaveBeenCalled();
  });
});

describe("Apple's sheet", () => {
  it('a cancel: nothing is revoked or deleted', async () => {
    const { d, order } = deps({ requestCode: vi.fn(async () => ({ kind: 'canceled' as const })) });
    expect(await deleteWithApple(d)).toEqual({ kind: 'canceled' });
    expect(order).toEqual([]);
  });

  it('a failure without a cancel: the same choice as for 409; nothing revoked or deleted', async () => {
    const { d, order } = deps({ requestCode: vi.fn(async () => ({ kind: 'unavailable' as const })) });
    expect(await deleteWithApple(d)).toEqual({ kind: 'choose', reason: 'unavailable', canRetry: true });
    expect(order).toEqual([]);
  });

  it('not offered here after all (no sheet): deletes as today', async () => {
    const { d, order } = deps({ requestCode: vi.fn(async () => ({ kind: 'not-offered' as const })) });
    expect(await deleteWithApple(d)).toEqual({ kind: 'deleted' });
    expect(order).toEqual(['delete']);
  });
});

describe('deletion exactly as today: Apple is never asked', () => {
  it.each([
    ['apple_linked false', { appleLinked: 'not-linked' as const }],
    ['apple_linked unreadable', { appleLinked: 'unknown' as const }],
    ['no Apple sheet on this platform (Android, plain http)', { client: null }],
  ])('%s', async (_label, overrides) => {
    const { d, order } = deps(overrides);
    expect(await deleteWithApple(d)).toEqual({ kind: 'deleted' });
    expect(order).toEqual(['delete']);
  });

  it('the person chose to delete without disconnecting, or Apple is already disconnected', async () => {
    const { d, order } = deps();
    expect(await deleteWithApple(d, { skipApple: true })).toEqual({ kind: 'deleted' });
    expect(order).toEqual(['delete']);
  });
});

describe('failures around the revoke', () => {
  it('revoked, then the delete fails: the error is the deletion’s own, and Apple is marked disconnected', async () => {
    const failure = new Error('lost response');
    const { d, order } = deps({ deleteAccount: vi.fn(async () => Promise.reject(failure)) });
    await expect(deleteWithApple(d)).rejects.toBe(failure);
    expect(order).toEqual(['code', 'jwt', 'revoke', 'revoked']);
  });

  it('no fresh JWT: the deletion’s own error, and no revoke or delete is sent', async () => {
    const { d } = deps({ freshJwt: vi.fn(async () => Promise.reject(new AccountDeleteNotSentError())) });
    await expect(deleteWithApple(d)).rejects.toBeInstanceOf(AccountDeleteNotSentError);
    expect(d.revoke).not.toHaveBeenCalled();
    expect(d.deleteAccount).not.toHaveBeenCalled();
  });
});
