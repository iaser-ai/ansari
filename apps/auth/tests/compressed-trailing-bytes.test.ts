// GHSA-27r3-jxmh-p828: a compressed body followed by trailing bytes must not
// crash the process, on either route that reads a JSON body with
// `express.json()` (which inflates `Content-Encoding: gzip` by default).
//
// body-parser 2.3.0 left its gunzip stream piped from the request with no error
// listener once the frame was decoded, so the bytes after the frame reached a
// finished decoder whose error was thrown as an uncaught exception, ending the
// process. Fixed in body-parser 2.4.0 (express 5.3.0). The payload is the one
// the fix's own test sends: one gzip frame, a zero byte, then 100 KiB more, all
// in one request, so the trailing bytes arrive in later chunks.
//
// The verify route parses before any credential is checked, so anyone who can
// reach apps/auth reaches its parser; the WhatsApp exchange parses only after
// the key is authenticated.
import { request } from 'node:http';
import { gzipSync } from 'node:zlib';

import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

import { serviceUsers } from '@ansari/auth';

import { SERVICE_VERIFY_PATH } from '../src/routes/service-verify';
import { WHATSAPP_SESSION_PATH } from '../src/routes/whatsapp';
import { BASE, freshIp, startService, type Service } from './helpers/service';

const consoleSpies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
  vi.spyOn(console, level).mockImplementation(() => {})
);

let service: Service;
let whatsappKey: string;

beforeAll(async () => {
  service = await startService();
  const owner = await serviceUsers.createServiceUser(service.db, 'whatsapp');
  const created = await service.auth.api.createApiKey({
    body: {
      userId: owner.id,
      prefix: serviceUsers.keyPrefix('whatsapp', 'development'),
      name: 'test',
      permissions: { whatsapp: ['mint'] },
      rateLimitEnabled: false,
    },
  });
  whatsappKey = created.key;
});

afterAll(async () => {
  await service?.close();
  for (const spy of consoleSpies) spy.mockRestore();
});

const uncaught: unknown[] = [];
const record = (error: unknown) => uncaught.push(error);

beforeEach(() => {
  uncaught.length = 0;
  process.on('uncaughtException', record);
});

afterEach(() => {
  process.off('uncaughtException', record);
});

/** POST `body` exactly as written (no client-side encoding) and read the answer. */
function postBytes(path: string, body: Buffer, headers: Record<string, string>): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = request(
      `${service.publicUrl}${path}`,
      {
        method: 'POST',
        headers: { origin: BASE, 'x-real-ip': freshIp(), ...headers, 'content-length': String(body.length) },
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => (text += chunk));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, text }));
      }
    );
    req.on('error', reject);
    req.end(body);
  });
}

const gzipWithTrailingBytes = (json: string) =>
  Buffer.concat([gzipSync(json), Buffer.from([0x00]), Buffer.alloc(100 * 1024, 0x58)]);

/** The trailing bytes reach the decoder after the answer: wait, then the process must still be whole and serving. */
async function expectStillUp(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(uncaught).toEqual([]);
  const health = await fetch(`${service.publicUrl}/health`);
  expect(health.status).toBeLessThan(500);
}

it('verify-key: a gzip body with trailing bytes is decoded, answered, and the service stays up', async () => {
  // A well-formed body for a key never issued: only a correctly decoded body is answered `{ valid: false }`.
  const body = JSON.stringify({ key: `ansari_mcp_${'Q'.repeat(64)}`, permissions: { mcp: ['complete'] } });
  const response = await postBytes(SERVICE_VERIFY_PATH, gzipWithTrailingBytes(body), {
    'content-type': 'application/json',
    'content-encoding': 'gzip',
  });
  expect(response).toEqual({ status: 200, text: '{"valid":false}' });
  await expectStillUp();
});

it('WhatsApp exchange: a gzip body with trailing bytes is decoded, answered, and the service stays up', async () => {
  // Only a correctly decoded body mints a token.
  const bsuid = `US.${'1'.repeat(20)}`;
  const response = await postBytes(WHATSAPP_SESSION_PATH, gzipWithTrailingBytes(JSON.stringify({ bsuid })), {
    authorization: `Bearer ${whatsappKey}`,
    'content-type': 'application/json',
    'content-encoding': 'gzip',
  });
  expect(response.status, response.text).toBe(200);
  expect(JSON.parse(response.text)).toHaveProperty('token');
  await expectStillUp();
});
