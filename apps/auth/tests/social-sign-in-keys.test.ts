// A provider key outage on POST /sign-in/social (#466, architect 2026-12-08):
// when a provider's signing keys cannot be had (no set inside its maximum age
// plus grace, whether the fetch just failed or is inside its 30 s cooldown),
// the answer is the fixed 503, uncounted. With keys in hand, a token naming a
// kid that is not among them stays a counted 401.
//
// Test plan, named so nobody "fixes" it later: a set that leaves its grace
// between the before hook's availability check and the verifier is a 401 and
// counted, never a retry. Pinned below with the injected clock.
import { request } from 'node:http';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { GOOGLE_JWKS_URL, JWKS_GRACE_MS, JWKS_MAX_AGE_MS, JWKS_MIN_FETCH_INTERVAL_MS, JwksCache } from '../../../packages/auth/src/social/jwks-cache';
import {
  clearSocialEnv,
  googleClaims,
  KeyEndpoints,
  NONCE,
  setSocialEnv,
  signToken,
  testKey,
  type TestKey,
} from '../../../packages/auth/tests/social/helpers';
import { socialRefusalKey } from '../src/limits/social-limiter';
import { SERVICE_UNAVAILABLE_BODY, SOCIAL_SIGN_IN_PATH } from '../src/routes/social-sign-in';
import { BASE, freshIp, startService, type Service } from './helpers/service';

let service: Service;
let endpoints: KeyEndpoints;
let gKey: TestKey;
let clock = Date.now();
const warnings: string[] = [];
const reports: string[] = [];

beforeAll(async () => {
  setSocialEnv();
  gKey = await testKey('g1');
});

afterAll(() => {
  clearSocialEnv();
});

/** A fresh service per test: each starts with an empty key cache (a restart). */
beforeEach(async () => {
  await service?.close();
  endpoints = new KeyEndpoints();
  endpoints.sets.set(GOOGLE_JWKS_URL, [gKey.jwk]);
  warnings.length = 0;
  reports.length = 0;
  clock = Date.now();
  service = await startService({
    socialDeps: { fetch: endpoints.fetch, now: () => clock, logRole: () => {}, warn: (m) => warnings.push(m), report: (where) => reports.push(where) },
  });
});

afterAll(async () => {
  await service?.close();
});

function post(body: unknown, ip = freshIp()): Promise<{ status: number; json: unknown }> {
  const { hostname, port } = new URL(service.publicUrl);
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: hostname,
        port: Number(port),
        method: 'POST',
        path: SOCIAL_SIGN_IN_PATH,
        headers: { 'content-type': 'application/json', origin: BASE, 'x-real-ip': ip },
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (c: string) => (text += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, json: text ? JSON.parse(text) : null }));
      }
    );
    req.on('error', reject);
    req.end(JSON.stringify(body));
  });
}

const body = async (kid?: string) => ({
  provider: 'google',
  idToken: { token: await signToken(googleClaims(), { key: gKey, kid }), nonce: NONCE },
});

async function counted(ips: string[]): Promise<number> {
  let total = 0;
  for (const ip of ips) {
    const [row] = (await service.client.query<{ count: number }>('select count from auth.rate_limit where key = $1', [socialRefusalKey(ip)])).rows;
    total += row ? Number(row.count) : 0;
  }
  return total;
}

const UNAVAILABLE = { status: 503, json: SERVICE_UNAVAILABLE_BODY };

describe('keys cannot be had: the fixed 503, uncounted', () => {
  it('the endpoint down from cold: 20 requests from one IP are each the 503, and nothing is counted', async () => {
    endpoints.mode = 'down';
    const ip = freshIp();
    for (let i = 0; i < 20; i++) expect(await post(await body(), ip)).toEqual(UNAVAILABLE);
    expect(await counted([ip])).toBe(0);
    // Inside the 30 s cooldown: one fetch, however many requests.
    expect(endpoints.count(GOOGLE_JWKS_URL)).toBe(1);
  });

  it('100 concurrent well-formed requests from cold, the endpoint down: one fetch, 100 answers of 503, nothing counted', async () => {
    endpoints.mode = 'down';
    const ips = Array.from({ length: 100 }, () => freshIp());
    const bodies = await Promise.all(ips.map(() => body()));
    const answers = await Promise.all(ips.map((ip, i) => post(bodies[i], ip)));
    expect(answers.every((a) => a.status === 503)).toBe(true);
    expect(endpoints.count(GOOGLE_JWKS_URL)).toBe(1);
    expect(await counted(ips)).toBe(0);
  });

  it('a malformed request is the 400 and causes no outbound fetch, even from cold', async () => {
    expect((await post({ provider: 'google' })).status).toBe(400);
    expect((await post({ provider: 'google', idToken: { token: 'x', nonce: 'short' } })).status).toBe(400);
    expect(endpoints.calls).toEqual([]);
  });

  it('one warning per cooldown, naming the provider and nothing else', async () => {
    endpoints.mode = 'down';
    for (let i = 0; i < 5; i++) await post(await body());
    expect(warnings).toEqual(['[social] google signing keys are unavailable']);
    // Each unavailable answer goes to the reporter under its own 'where' (#470 floors them).
    expect(reports).toEqual(Array(5).fill('social-sign-in-keys-google'));
    clock += JWKS_MIN_FETCH_INTERVAL_MS;
    await post(await body());
    expect(warnings).toHaveLength(2);
  });

  it('a set past its grace with the endpoint down: the 503', async () => {
    expect((await post(await body())).status).toBe(200);
    endpoints.mode = 'down';
    clock += JWKS_MAX_AGE_MS + JWKS_GRACE_MS + 1;
    expect(await post(await body())).toEqual(UNAVAILABLE);
  });
});

describe('keys in hand: verification as usual', () => {
  it('the endpoint down with a set inside its grace: normal verification', async () => {
    expect((await post(await body())).status).toBe(200);
    endpoints.mode = 'down';
    clock += JWKS_MAX_AGE_MS + 1;
    expect((await post(await body())).status).toBe(200);
  });

  it('a usable set and a token naming an unknown kid: 401, counted', async () => {
    expect((await post(await body())).status).toBe(200);
    const ip = freshIp();
    expect((await post(await body('not-a-published-kid'), ip)).status).toBe(401);
    expect(await counted([ip])).toBe(1);
  });

  it('the check reads nothing of the token: from cold with the endpoint down, a garbage token and a good one get the same 503', async () => {
    endpoints.mode = 'down';
    const garbage = { provider: 'google', idToken: { token: 'not-a-jwt', nonce: NONCE } };
    expect(await post(garbage)).toEqual(UNAVAILABLE);
    expect(await post(await body('any-kid'))).toEqual(UNAVAILABLE);
  });

  it('a set that leaves its grace between the hook and the verifier: 401 and counted, never a retry', async () => {
    expect((await post(await body())).status).toBe(200);
    endpoints.mode = 'down';
    clock += JWKS_MAX_AGE_MS + JWKS_GRACE_MS - 1;
    const original = JwksCache.prototype.available;
    const crossing = vi.spyOn(JwksCache.prototype, 'available').mockImplementation(async function (this: JwksCache) {
      const usable = await original.call(this);
      clock += 2; // the set crosses its grace after the hook said yes
      return usable;
    });
    const ip = freshIp();
    try {
      expect((await post(await body(), ip)).status).toBe(401);
    } finally {
      crossing.mockRestore();
    }
    expect(await counted([ip])).toBe(1);
  });
});
