// The `apple-revoke-failed` alert under Sentry's production defaults (#466,
// S10): one event per window with exactly its fields, nothing that names a
// person or a secret, and a tally of its own. Only the transport is replaced.
// Its own file: the Console integration patches `console` for the process.
import { generateKeyPairSync } from 'node:crypto';
import { request } from 'node:http';

import * as Sentry from '@sentry/node';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { APPLE_BUNDLE, APPLE_SERVICES_ID, clearSocialEnv, setSocialEnv } from '../../../packages/auth/tests/social/helpers';
import { APPLE_REVOKE_ALERT_MESSAGE, createExchangeAlerts, SERVICE_SENTRY_OPTIONS } from '../src/alerts';
import { resolveAppleRevocation } from '../src/apple/revocation-config';
import { signUpTokens, startService, type Service } from './helpers/service';

type Event = { message?: string; extra?: Record<string, unknown>; tags?: Record<string, string> };

const envelopes: unknown[] = [];
let service: Service;
let pem: string;
const CODE = 'c.SECRETCODEMARKER';
const APPLE_SUB = 'APPLESUBMARKER';

beforeAll(async () => {
  Sentry.init({
    dsn: 'https://public@o0.ingest.sentry.io/0',
    environment: 'test',
    ...SERVICE_SENTRY_OPTIONS,
    transport: () => ({
      send: async (envelope) => {
        envelopes.push(envelope);
        return {};
      },
      flush: async () => true,
    }),
  });
  setSocialEnv();
  pem = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const apple = resolveAppleRevocation({
    APPLE_TEAM_ID: 'TEAM123456',
    APPLE_KEY_ID: 'KEY1234567',
    APPLE_PRIVATE_KEY: pem,
    APPLE_CLIENT_ID: APPLE_SERVICES_ID,
    APPLE_APP_BUNDLE_IDENTIFIER: [APPLE_BUNDLE],
  });
  // Apple refuses every exchange: the alert's path. The real alert, real send.
  service = await startService({
    account: { apple, fetch: async () => Response.json({ error: 'invalid_grant' }, { status: 400 }) },
  });
});

afterAll(async () => {
  clearSocialEnv();
  await service?.close();
  await Sentry.close();
});

function revoke(jwt: string): Promise<number> {
  const { hostname, port } = new URL(service.publicUrl);
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: hostname,
        port: Number(port),
        method: 'POST',
        path: '/api/account/apple/revoke',
        headers: { authorization: `Bearer ${jwt}`, 'content-type': 'application/json' },
      },
      (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode ?? 0));
      }
    );
    req.on('error', reject);
    req.end(JSON.stringify({ code: CODE, client: 'ios' }));
  });
}

const events = () =>
  envelopes
    .flatMap((e) => (e as [unknown, [{ type: string }, Event][]])[1])
    .filter(([header]) => header.type === 'event')
    .map(([, event]) => event);

describe('apple-revoke-failed', () => {
  it('one event with exactly {kind, stage, appleStatus, windowSeconds}; nothing that names a person or a secret; once per window; another kind still fires', async () => {
    const user = await signUpTokens(service, 'sentry-apple@example.com');
    await service.client.query(
      `insert into auth.account (id, account_id, provider_id, user_id, created_at, updated_at) values (gen_random_uuid(), $1, 'apple', $2, now(), now())`,
      [APPLE_SUB, user.id]
    );
    expect(await revoke(user.jwt)).toBe(502);
    expect(await revoke(user.jwt)).toBe(502);
    // Another kind sharing the window length, on its own tally, still fires.
    createExchangeAlerts().keyRefused('USAGE_EXCEEDED');
    await Sentry.flush(2000);

    const apple = events().filter((e) => e.message === `${APPLE_REVOKE_ALERT_MESSAGE}: apple-revoke-failed`);
    expect(apple).toHaveLength(1);
    expect(apple[0]?.extra).toEqual({ kind: 'apple-revoke-failed', stage: 'token', appleStatus: 400, windowSeconds: 300 });
    expect(apple[0]?.tags).toMatchObject({ alert: 'apple-revoke' });
    expect(events().some((e) => e.message?.includes('key-refused'))).toBe(true);

    const serialized = JSON.stringify(envelopes);
    for (const secret of [CODE, APPLE_SUB, user.id, 'sentry-apple@example.com', user.jwt, ...pem.split('\n').filter((l) => l && !l.startsWith('-----'))]) {
      expect(serialized).not.toContain(secret);
    }
    // No client secret either: no ES256 JWT for Apple's audience appears.
    expect(serialized).not.toMatch(/eyJhbGciOiJFUzI1Ni/);
  });
});
