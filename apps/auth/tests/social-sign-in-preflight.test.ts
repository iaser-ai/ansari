// CORS preflight for POST /api/auth/sign-in/social (#466, architect 2026-12-08).
// A web sign-in is a cross-origin JSON POST, so the browser sends OPTIONS
// first. A preflight is never a sign-in attempt: it must never reach the
// social handler's refusal count, or ten web sign-ins from one address in a
// minute would lock that address out.
import { request } from 'node:http';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CLIENT_HEADER } from '@ansari/auth';

import { clearSocialEnv, setSocialEnv } from '../../../packages/auth/tests/social/helpers';
import { socialRefusalKey } from '../src/limits/social-limiter';
import { ALLOWED_HEADERS } from '../src/middleware/cors';
import { SOCIAL_SIGN_IN_PATH } from '../src/routes/social-sign-in';
import { BASE, freshIp, startService, type Service } from './helpers/service';

let service: Service;

beforeAll(async () => {
  setSocialEnv();
  service = await startService();
});
afterAll(async () => {
  clearSocialEnv();
  await service?.close();
});

function preflight(origin: string, ip: string): Promise<{ status: number; headers: Record<string, string | string[] | undefined> }> {
  const { hostname, port } = new URL(service.publicUrl);
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: hostname,
        port: Number(port),
        method: 'OPTIONS',
        path: SOCIAL_SIGN_IN_PATH,
        headers: {
          origin,
          'x-real-ip': ip,
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'content-type, x-ansari-client',
        },
      },
      (res) => {
        res.resume();
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers }));
      }
    );
    req.on('error', reject);
    req.end();
  });
}

async function refusals(ip: string): Promise<number> {
  const [row] = (await service.client.query<{ count: number }>('select count from auth.rate_limit where key = $1', [socialRefusalKey(ip)])).rows;
  return row ? Number(row.count) : 0;
}

describe('the CORS preflight of /sign-in/social', () => {
  it('X-Ansari-Client is an allowed request header today', () => {
    expect(ALLOWED_HEADERS.map((h) => h.toLowerCase())).toEqual(expect.arrayContaining(['content-type', CLIENT_HEADER.toLowerCase()]));
  });

  it('from the trusted web origin: the CORS answer with content-type and x-ansari-client allowed; 20 of them count nothing', async () => {
    const ip = freshIp();
    for (let i = 0; i < 20; i++) {
      const res = await preflight(BASE, ip);
      expect(res.status).toBe(204);
      expect(res.headers['access-control-allow-origin']).toBe(BASE);
      expect(String(res.headers['access-control-allow-methods'])).toContain('POST');
      const allowed = String(res.headers['access-control-allow-headers']).toLowerCase();
      expect(allowed).toContain('content-type');
      expect(allowed).toContain('x-ansari-client');
    }
    expect(await refusals(ip)).toBe(0);
  });

  it('from an untrusted origin (corsFor passes it on): an empty 204, no allow headers, not counted, never a 429', async () => {
    const ip = freshIp();
    for (let i = 0; i < 20; i++) {
      const res = await preflight('https://evil.example', ip);
      expect(res.status).toBe(204);
      expect(res.headers['access-control-allow-origin']).toBeUndefined();
      expect(res.headers['access-control-allow-headers']).toBeUndefined();
    }
    expect(await refusals(ip)).toBe(0);
  });
});
