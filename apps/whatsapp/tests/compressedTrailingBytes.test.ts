/**
 * GHSA-27r3-jxmh-p828: a compressed body followed by trailing bytes must not crash the process.
 *
 * The webhook reads its body with `express.raw()`, which inflates `Content-Encoding: gzip` by default, and it does so before the
 * signature check: anyone who can reach the URL reaches the parser. body-parser 2.3.0 left its gunzip stream piped from the request
 * with no error listener once the frame was decoded, so the bytes after the frame reached a finished decoder whose error was thrown
 * as an uncaught exception, ending the process. Fixed in body-parser 2.4.0 (express 5.3.0). The payload is the one the fix's own
 * test sends: one gzip frame, a zero byte, then 100 KiB more, all in one request, so the trailing bytes arrive in later chunks.
 */
import { request, type IncomingMessage, type Server } from 'node:http';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { sign, startApp, webhookPayload, type TestApp } from './helpers/app';

let app: TestApp | undefined;
const uncaught: unknown[] = [];
/** Called when an uncaught exception arrives, to end a wait early (the crash is the outcome being tested). */
let onUncaught: (() => void) | undefined;
const record = (error: unknown) => {
  uncaught.push(error);
  onUncaught?.();
};

beforeEach(() => {
  uncaught.length = 0;
  process.on('uncaughtException', record);
});

afterEach(async () => {
  process.off('uncaughtException', record);
  onUncaught = undefined;
  await app?.close();
  app = undefined;
});

/**
 * Settles once the trailing bytes can no longer do anything: the server has read the whole of the next request ('end' on
 * its own request object) and every stream that request was piped into (the decoder) has closed; or at once, when an
 * uncaught exception arrives. Decoding runs on zlib's thread pool, so a decoder error can follow the request's 'end':
 * waiting for the decoder to close is what makes this deterministic, where a fixed sleep could pass without the bytes
 * ever reaching it. Installed ahead of Express's own listener so it sees every `pipe`, and it adds no 'error' listener
 * anywhere, so it cannot swallow the crash it waits for. Resolves with the number of streams the request was piped into.
 */
function trailingBytesSettled(server: Server): Promise<number> {
  return new Promise((resolve) => {
    onUncaught = () => resolve(0);
    server.prependOnceListener('request', (req: IncomingMessage) => {
      const destinations: Promise<void>[] = [];
      const pipe = req.pipe.bind(req);
      req.pipe = ((destination, options) => {
        destinations.push(new Promise((closed) => destination.once('close', () => closed())));
        return pipe(destination, options);
      }) as typeof req.pipe;
      req.once('end', () => void Promise.all(destinations).then(() => resolve(destinations.length)));
    });
  });
}

/** POST `body` to `url` with the given headers, exactly as written (no client-side encoding), and read the answer. */
function postBytes(url: string, body: Buffer, headers: Record<string, string>): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = request(url, { method: 'POST', headers: { ...headers, 'Content-Length': String(body.length) } }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => (text += chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

it('decodes a gzip body with trailing bytes, answers it, and stays up', async () => {
  app = await startApp();
  // Signed over the decoded JSON: only a correctly decoded body passes the signature check.
  const json = JSON.stringify(webhookPayload());
  const body = Buffer.concat([gzipSync(json), Buffer.from([0x00]), Buffer.alloc(100 * 1024, 0x58)]);

  const settled = trailingBytesSettled(app.server);
  const response = await postBytes(`${app.url}/whatsapp/v3`, body, {
    'Content-Type': 'application/json',
    'Content-Encoding': 'gzip',
    'X-Hub-Signature-256': sign(json),
  });
  expect(response.status, response.text).toBe(200);
  await app.settle();

  // The trailing bytes reach the decoder after the answer: wait until they have gone wherever the parser sends them.
  const pipedInto = await settled;
  expect(uncaught).toEqual([]);
  // The body went through a decoder, and the wait covered it.
  expect(pipedInto).toBeGreaterThan(0);

  // And the service still answers.
  const after = await app.post(webhookPayload());
  expect(after.status).toBe(200);
  await app.settle();
});
