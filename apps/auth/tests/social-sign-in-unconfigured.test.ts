// Section 1's "provider not configured on this deployment → 404" over HTTP
// (#466): the default of every self-hosted deployment now that the route is
// open. Here Google is configured and Apple is not.
import { request } from 'node:http';

import { afterAll, beforeAll, expect, it } from 'vitest';

import { clearSocialEnv, setSocialEnv } from '../../../packages/auth/tests/social/helpers';
import { SOCIAL_SIGN_IN_PATH } from '../src/routes/social-sign-in';
import { BASE, freshIp, startService, type Service } from './helpers/service';

let service: Service;
const fetches: string[] = [];

beforeAll(async () => {
  setSocialEnv();
  delete process.env.APPLE_CLIENT_ID;
  delete process.env.APPLE_APP_BUNDLE_IDENTIFIER;
  service = await startService({
    socialDeps: { fetch: async (input) => (fetches.push(String(input)), new Response('{}', { status: 500 })) },
  });
});
afterAll(async () => {
  clearSocialEnv();
  await service?.close();
});

function post(body: unknown): Promise<{ status: number; json: unknown }> {
  const { hostname, port } = new URL(service.publicUrl);
  return new Promise((resolve, reject) => {
    const req = request(
      { host: hostname, port: Number(port), method: 'POST', path: SOCIAL_SIGN_IN_PATH, headers: { origin: BASE, 'x-real-ip': freshIp(), 'content-type': 'application/json' } },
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

it('a provider this deployment does not configure: 404 PROVIDER_NOT_FOUND, and no key endpoint is asked', async () => {
  const res = await post({ provider: 'apple', idToken: { token: 'x.y.z', nonce: 'n'.repeat(43) } });
  expect(res.status).toBe(404);
  expect(res.json).toMatchObject({ code: 'PROVIDER_NOT_FOUND' });
  expect(fetches).toEqual([]);
  expect(Object.keys(service.auth.options.socialProviders ?? {})).toEqual(['google']);
});
