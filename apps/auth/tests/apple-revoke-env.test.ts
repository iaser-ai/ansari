// S10's wiring from the environment (#466, Claude's review): apps/auth reads
// APPLE_TEAM_ID, APPLE_KEY_ID and APPLE_PRIVATE_KEY at boot and hands the result
// to the account router. Without this test, a broken wire would ship revocation
// silently off, and the operator's check ("no warning means it is on") could
// not tell.
import { generateKeyPairSync } from 'node:crypto';

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { APPLE_BUNDLE, clearSocialEnv, setSocialEnv, signToken, testKey, type TestKey } from '../../../packages/auth/tests/social/helpers';
import { APPLE_JWKS_URL } from '../../../packages/auth/src/social/jwks-cache';
import { APPLE_REVOKE_URL, APPLE_TOKEN_URL } from '../src/apple/client';
import { REVOCATION_WARNING_PREFIX } from '../src/apple/revocation-config';
import { APPLE_NOT_LINKED } from '../src/routes/account';
import { signUpTokens, startService, type Service } from './helpers/service';

const VARS = ['APPLE_TEAM_ID', 'APPLE_KEY_ID', 'APPLE_PRIVATE_KEY'] as const;
let pem: string;
let appleKey: TestKey;
let service: Service | undefined;
let seq = 0;

beforeAll(async () => {
  pem = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  appleKey = await testKey('apple-env-k1');
});

afterEach(async () => {
  await service?.close();
  service = undefined;
  for (const name of VARS) delete process.env[name];
  clearSocialEnv();
  vi.restoreAllMocks();
});

const appleFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const url = String(input);
  if (url === APPLE_JWKS_URL) return Response.json({ keys: [appleKey.jwk] });
  if (url === APPLE_TOKEN_URL) {
    const sub = new URLSearchParams(String(init?.body)).get('code') ?? '';
    return Response.json({ id_token: await signToken({ iss: 'https://appleid.apple.com', aud: APPLE_BUNDLE, sub }, { key: appleKey }), refresh_token: 'r' });
  }
  if (url === APPLE_REVOKE_URL) return new Response(null, { status: 200 });
  return new Response(null, { status: 404 });
};

async function linkedUser(s: Service) {
  const user = await signUpTokens(s, `apple-env-${++seq}@example.com`);
  const sub = `apple-env-sub-${seq}`;
  await s.client.query(
    `insert into auth.account (id, account_id, provider_id, user_id, created_at, updated_at) values (gen_random_uuid(), $1, 'apple', $2, now(), now())`,
    [sub, user.id]
  );
  return { ...user, sub };
}

async function call(s: Service, path: string, jwt: string, body?: unknown) {
  const res = await fetch(`${s.publicUrl}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${jwt}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, json: text ? (JSON.parse(text) as Record<string, unknown>) : null };
}

describe('revocation configured through the environment', () => {
  it('all three valid: no warning, and revocation is on (apple_linked, a 204, the caller-without-Apple 400)', async () => {
    setSocialEnv();
    Object.assign(process.env, { APPLE_TEAM_ID: 'TEAM123456', APPLE_KEY_ID: 'KEY1234567', APPLE_PRIVATE_KEY: pem.replace(/\n/g, '\\n') });
    const warn = vi.spyOn(console, 'warn');
    service = await startService({ account: { fetch: appleFetch, appleAlert: () => {} } });
    expect(warn.mock.calls.filter(([m]) => String(m).startsWith(REVOCATION_WARNING_PREFIX))).toEqual([]);

    const user = await linkedUser(service);
    expect((await call(service, '/api/account/me', user.jwt)).json?.apple_linked).toBe(true);
    expect((await call(service, '/api/account/apple/revoke', user.jwt, { code: user.sub, client: 'ios' })).status).toBe(204);
    const other = await signUpTokens(service, `apple-env-none-${++seq}@example.com`);
    expect(await call(service, '/api/account/apple/revoke', other.jwt, { code: 'c', client: 'ios' })).toEqual({ status: 400, json: APPLE_NOT_LINKED });
  });

  it('a partial set: boot succeeds, the endpoint is 404, apple_linked false, and exactly one warning naming only the variables', async () => {
    setSocialEnv();
    Object.assign(process.env, { APPLE_TEAM_ID: 'TEAM123456', APPLE_PRIVATE_KEY: pem });
    const lines: string[] = [];
    const warn = vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(' ')));
    service = await startService({ account: { fetch: appleFetch } });
    const ours = lines.filter((l) => l.includes('[apple]'));
    expect(ours).toEqual([`${REVOCATION_WARNING_PREFIX} APPLE_KEY_ID`]);
    for (const line of pem.split('\n').filter((l) => l && !l.startsWith('-----'))) expect(lines.join('\n')).not.toContain(line);
    expect(lines.join('\n')).not.toContain('TEAM123456');
    warn.mockRestore();

    const user = await linkedUser(service);
    expect((await call(service, '/api/account/me', user.jwt)).json?.apple_linked).toBe(false);
    const res = await fetch(`${service.publicUrl}/api/account/apple/revoke`, {
      method: 'POST',
      headers: { authorization: `Bearer ${user.jwt}`, 'content-type': 'application/json' },
      body: JSON.stringify({ code: 'c', client: 'ios' }),
    });
    expect({ status: res.status, text: await res.text() }).toEqual({ status: 404, text: '' });
  });
});
