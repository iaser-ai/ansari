// POST /sign-in/social with no usable X-Real-IP (#466): production refuses it
// with 400 before any budget, so nothing reaches a shared bucket; outside
// production every such request shares one `no-ip` bucket, as better-auth's
// own fallback does.
import { request } from 'node:http';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { clearSocialEnv, setSocialEnv } from '../../../packages/auth/tests/social/helpers';
import { socialRefusalKey, socialRequestKey } from '../src/limits/social-limiter';
import { SOCIAL_SIGN_IN_PATH } from '../src/routes/social-sign-in';
import { BASE, startService, type Service } from './helpers/service';

let production: Service;
let development: Service;

beforeAll(async () => {
  setSocialEnv();
  production = await startService({ production: true });
  development = await startService({ production: false });
});
afterAll(async () => {
  clearSocialEnv();
  await production?.close();
  await development?.close();
});

function post(service: Service, headers: Record<string, string> = {}): Promise<{ status: number; json: unknown }> {
  const { hostname, port } = new URL(service.publicUrl);
  return new Promise((resolve, reject) => {
    const req = request(
      { host: hostname, port: Number(port), method: 'POST', path: SOCIAL_SIGN_IN_PATH, headers: { origin: BASE, 'content-type': 'application/json', ...headers } },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (c: string) => (text += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, json: text ? JSON.parse(text) : null }));
      }
    );
    req.on('error', reject);
    req.end(JSON.stringify({ provider: 'google' }));
  });
}

async function rowCount(service: Service, key: string): Promise<number> {
  const [row] = (await service.client.query<{ count: number }>('select count from auth.rate_limit where key = $1', [key])).rows;
  return row ? Number(row.count) : 0;
}

describe('no usable client IP', () => {
  it.each([{}, { 'x-real-ip': 'not-an-ip' }, { 'x-real-ip': '198.51.100.1, 198.51.100.2' }])(
    'production: 400 Client IP unavailable, before any budget (%o)',
    async (headers) => {
      const res = await post(production, headers);
      expect(res).toEqual({ status: 400, json: { message: 'Client IP unavailable' } });
      expect(await rowCount(production, socialRefusalKey(null))).toBe(0);
      expect(await rowCount(production, socialRequestKey(null))).toBe(0);
    }
  );

  it('outside production: the request is answered, and counted in the one no-ip bucket', async () => {
    const res = await post(development);
    expect(res.status).toBe(400);
    expect(await rowCount(development, socialRefusalKey(null))).toBe(1);
    expect(await rowCount(development, socialRequestKey(null))).toBe(1);
  });
});
