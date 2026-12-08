// The request shapes the five used POST routes admit (issue #467). better-call,
// which parses every request body for Better Auth, changed how it admits one
// between 1.4.0 (better-auth 1.7.7) and 1.4.6 (better-auth 1.7.29): the media
// type must now EQUAL an allowed type instead of containing it, and a request
// with no Content-Type whose body is empty is now admitted instead of refused
// (`better-call/dist/utils.mjs`, `getBody`). This table is the contract: it was
// measured at better-auth 1.7.7, before the version moved, and every cell must
// answer the same after it.
//
// Every caller sends `application/json` exactly: apps/frontend's customFetch
// sets it on a JSON string body, and apps/api's authServiceFetch on every body
// (which covers the released mobile app: its own header ends at apps/api's
// /v2/users layer). The other JSON spellings are what a client library or a
// proxy may produce. The requests are sent raw, through node:http, because
// fetch adds `text/plain;charset=UTF-8` to a string body sent without a
// Content-Type.
import { request } from 'node:http';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  BASE,
  clearSignUpCeiling,
  freshIp,
  signUpTokens,
  startService,
  STRONG_PASSWORD,
  type Service,
} from './helpers/service';

const NEW_PASSWORD = 'Another-Strong-Passphrase-42';

let service: Service;
let seq = 0;
const nextEmail = (label: string) => `shape-${label}-${++seq}@example.com`;

beforeAll(async () => {
  service = await startService();
});
afterAll(async () => {
  await service?.close();
});

/** A request shape: the Content-Type sent (none when null) and whether the JSON body is sent. */
type Shape = { name: string; contentType: string | null; withBody: boolean };

const SHAPES: Shape[] = [
  { name: 'application/json (every caller)', contentType: 'application/json', withBody: true },
  { name: 'application/json; charset=utf-8', contentType: 'application/json; charset=utf-8', withBody: true },
  { name: 'application/json;charset=UTF-8', contentType: 'application/json;charset=UTF-8', withBody: true },
  { name: 'Application/JSON', contentType: 'Application/JSON', withBody: true },
  { name: 'no Content-Type, JSON body', contentType: null, withBody: true },
  { name: 'no Content-Type, empty body', contentType: null, withBody: false },
];

/** What a request needs: its JSON body and, for sign-out, a session bearer. */
type Prepared = { body: unknown; bearer?: string };

/** Each used POST route and how to build one valid request for it from fresh state. */
const ROUTES: { path: string; prepare: () => Promise<Prepared> }[] = [
  {
    path: '/api/auth/sign-in/email',
    prepare: async () => {
      const email = nextEmail('sign-in');
      await signUpTokens(service, email);
      return { body: { email, password: STRONG_PASSWORD } };
    },
  },
  {
    path: '/api/auth/sign-up/email',
    prepare: async () => {
      await clearSignUpCeiling(service);
      return {
        body: {
          email: nextEmail('sign-up'),
          password: STRONG_PASSWORD,
          first_name: 'Shape',
          last_name: 'Test',
          register_to_mail_list: false,
        },
      };
    },
  },
  {
    path: '/api/auth/request-password-reset',
    prepare: async () => {
      const email = nextEmail('request');
      await signUpTokens(service, email);
      return { body: { email } };
    },
  },
  {
    path: '/api/auth/reset-password',
    prepare: async () => {
      const email = nextEmail('reset');
      await signUpTokens(service, email);
      const res = await raw('/api/auth/request-password-reset', 'application/json', JSON.stringify({ email }));
      expect(res.status).toBe(200);
      const html = service.mail.find((m) => m.to === email)?.html ?? '';
      const token = /reset-password\?token=([A-Za-z0-9_-]+)"/.exec(html)?.[1];
      expect(token).toBeTruthy();
      return { body: { token, newPassword: NEW_PASSWORD } };
    },
  },
  {
    path: '/api/auth/sign-out',
    prepare: async () => {
      const { sessionToken } = await signUpTokens(service, nextEmail('sign-out'));
      return { body: {}, bearer: sessionToken };
    },
  },
];

type RawResponse = { status: number; text: string };

/** One POST, sent exactly as given: the Content-Type only when not null, the body only when given. */
function raw(path: string, contentType: string | null, body: string | null, bearer?: string): Promise<RawResponse> {
  const url = new URL(BASE);
  const headers: Record<string, string> = {
    origin: url.origin,
    'x-real-ip': freshIp(),
    'content-length': String(body === null ? 0 : Buffer.byteLength(body)),
  };
  if (contentType !== null) headers['content-type'] = contentType;
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  const { port } = new URL(service.publicUrl);
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: Number(port), method: 'POST', path, headers }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => (text += chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text }));
    });
    req.on('error', reject);
    req.end(body ?? undefined);
  });
}

/**
 * A response reduced to what a caller depends on: the status, and the sorted
 * top-level keys of a success body or the `code` of an error body.
 */
function outcome({ status, text }: RawResponse): string {
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    return `${status} non-JSON`;
  }
  if (parsed === null || typeof parsed !== 'object') return `${status} ${JSON.stringify(parsed)}`;
  const record = parsed as Record<string, unknown>;
  if (status >= 400) return `${status} ${String(record.code ?? '(no code)')}`;
  return `${status} {${Object.keys(record).sort().join(',')}}`;
}

// Measured at better-auth 1.7.7 (better-call 1.4.0), 2026-12-08, before the
// version moved. A cell that changes is reported, never edited to pass.
//
// Neither header-less shape reaches better-call's media-type check: its Node
// adapter, which serves apps/auth, hands on no body at all when the request has
// no Content-Type or a zero Content-Length (`better-call/dist/adapters/node/
// request.mjs`, `get_raw_body`). The route then sees an empty body and answers
// with its own validation; sign-out reads no body and succeeds.
const MEASURED_AT_1_7_7: Record<string, Record<string, string>> = {
  '/api/auth/sign-in/email': {
    'application/json (every caller)': '200 {redirect,token,user}',
    'application/json; charset=utf-8': '200 {redirect,token,user}',
    'application/json;charset=UTF-8': '200 {redirect,token,user}',
    'Application/JSON': '200 {redirect,token,user}',
    'no Content-Type, JSON body': '400 VALIDATION_ERROR',
    'no Content-Type, empty body': '400 VALIDATION_ERROR',
  },
  '/api/auth/sign-up/email': {
    'application/json (every caller)': '200 {token,user}',
    'application/json; charset=utf-8': '200 {token,user}',
    'application/json;charset=UTF-8': '200 {token,user}',
    'Application/JSON': '200 {token,user}',
    'no Content-Type, JSON body': '400 INVALID_EMAIL',
    'no Content-Type, empty body': '400 INVALID_EMAIL',
  },
  '/api/auth/request-password-reset': {
    'application/json (every caller)': '200 {message,status}',
    'application/json; charset=utf-8': '200 {message,status}',
    'application/json;charset=UTF-8': '200 {message,status}',
    'Application/JSON': '200 {message,status}',
    'no Content-Type, JSON body': '400 VALIDATION_ERROR',
    'no Content-Type, empty body': '400 VALIDATION_ERROR',
  },
  '/api/auth/reset-password': {
    'application/json (every caller)': '200 {status}',
    'application/json; charset=utf-8': '200 {status}',
    'application/json;charset=UTF-8': '200 {status}',
    'Application/JSON': '200 {status}',
    'no Content-Type, JSON body': '400 INVALID_TOKEN',
    'no Content-Type, empty body': '400 INVALID_TOKEN',
  },
  '/api/auth/sign-out': {
    'application/json (every caller)': '200 {success}',
    'application/json; charset=utf-8': '200 {success}',
    'application/json;charset=UTF-8': '200 {success}',
    'Application/JSON': '200 {success}',
    'no Content-Type, JSON body': '200 {success}',
    'no Content-Type, empty body': '200 {success}',
  },
};

describe('request shapes on the used POST routes (#467)', () => {
  it('every route answers every shape as it did at better-auth 1.7.7', async () => {
    const measured: Record<string, Record<string, string>> = {};
    for (const { path, prepare } of ROUTES) {
      measured[path] = {};
      for (const shape of SHAPES) {
        const { body, bearer } = await prepare();
        const res = await raw(path, shape.contentType, shape.withBody ? JSON.stringify(body) : null, bearer);
        measured[path][shape.name] = outcome(res);
      }
    }
    expect(measured).toEqual(MEASURED_AT_1_7_7);
  });
});
