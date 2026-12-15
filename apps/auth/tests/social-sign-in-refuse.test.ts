// The refusal budget's own verdict (#466, S6, Codex review): each refusal is
// counted atomically as it is answered, and one past the limit is the 429.
// The early peek (`blocked`) is mocked away here to always see zero, as two
// requests racing past it on separate connections would, so only `refuse()`
// can stop the 11th.
import { request } from 'node:http';

import { limits } from '@ansari/auth';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { clearSocialEnv, setSocialEnv } from '../../../packages/auth/tests/social/helpers';
import { createSocialLimiter } from '../src/limits/social-limiter';
import { SOCIAL_SIGN_IN_PATH } from '../src/routes/social-sign-in';
import { BASE, freshIp, startService, type Service } from './helpers/service';

vi.mock('@ansari/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@ansari/auth')>();
  return { ...actual, peekWindow: async () => ({ count: 0, retryAfter: 0 }) };
});

let service: Service;

beforeAll(async () => {
  setSocialEnv();
  service = await startService();
});
afterAll(async () => {
  clearSocialEnv();
  await service?.close();
});

function post(ip: string): Promise<number> {
  const { hostname, port } = new URL(service.publicUrl);
  return new Promise((resolve, reject) => {
    const req = request(
      { host: hostname, port: Number(port), method: 'POST', path: SOCIAL_SIGN_IN_PATH, headers: { origin: BASE, 'x-real-ip': ip, 'content-type': 'application/json' } },
      (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode ?? 0));
      }
    );
    req.on('error', reject);
    req.end(JSON.stringify({ provider: 'google' }));
  });
}

describe('refuse() decides', () => {
  it('with the peek seeing nothing, the refusal past the limit is still the 429', async () => {
    const ip = freshIp();
    const max = limits.SIGN_IN_SOCIAL_REFUSED_PER_IP.max;
    const statuses: number[] = [];
    for (let i = 0; i < max + 3; i++) statuses.push(await post(ip));
    expect(statuses.slice(0, max).every((s) => s === 400)).toBe(true);
    expect(statuses.slice(max)).toEqual([429, 429, 429]);
  });

  it('concurrent refuse() calls on one IP: exactly the limit pass', async () => {
    const limiter = createSocialLimiter(service.db);
    const ip = freshIp();
    const verdicts = await Promise.all(Array.from({ length: 30 }, () => limiter.refuse(ip)));
    expect(verdicts.filter((v) => v === null)).toHaveLength(limits.SIGN_IN_SOCIAL_REFUSED_PER_IP.max);
  });
});
