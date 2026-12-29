// Issue #470: every 5xx apps/auth answers is one Sentry event, and neither the
// event nor the service's own output carries the raw error. A failing database
// call is planted at the two phases of Better Auth's router: its rate
// limiter's storage, in the router's `onRequest` (get-session: no `false`
// rule), and inside an endpoint (sign-in/email: rate limiter off by
// ROUTER_RULES, so the endpoint's own limiter is the first query). Before the
// fix, the first was answered by Express's default handler, which logs the raw
// error; the second by better-call, which prints it (`# SERVER_ERROR`).
//
// Production-shaped: every request goes to an app built under
// NODE_ENV=production (Express's default handler answers and logs by
// environment) with the production client-IP rule on, Sentry's default integrations on
// with the service's own options, only the transport replaced. Its own file:
// the Console integration patches `console` for the whole process.
import { createRequire } from 'node:module';
import { format } from 'node:util';

import * as Sentry from '@sentry/node';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { limits } from '@ansari/auth';

import { SERVICE_SENTRY_OPTIONS } from '../src/alerts';
import { createApp } from '../src/app';
import {
  authHandler,
  createServerErrorReporter,
  scrubbedError,
  unhandledError,
  type ServerErrorEvent,
} from '../src/server-errors';
import { send, serveApp, signUpTokens, startService, STRONG_PASSWORD, type Service } from './helpers/service';

// Joined at run time: Sentry's ContextLines integration sends the source
// lines around each stack frame, and the planted error's frames are in this
// file, so a literal value here would be found in every event.
const marker = (name: string) => [name, 'MARKER', '470'].join('');
const PLANTED_EMAIL = [marker('planted'), 'example.com'].join('@');
const FIXTURES = {
  plantedEmail: PLANTED_EMAIL,
  bodyEmail: marker('body'),
  bearer: marker('BEARER'),
  cookie: marker('COOKIE'),
  query: marker('QUERY'),
};

/** What drizzle raises for a failed query: the SQL and its parameters in the message, the driver's code on it. */
function driverError(): Error {
  return Object.assign(new Error(`Failed query: select "id" from "auth"."users" where "email" = $1\nparams: ${PLANTED_EMAIL}`), {
    code: 'XX000',
  });
}

/** Text no captured output line may contain. */
const RAW_OUTPUT = [PLANTED_EMAIL, '# SERVER_ERROR', 'Failed query'];
/** A V8 stack frame: Express's default handler logs `err.stack`. */
const STACK_FRAME = /^\s+at .+/m;

type CapturedEvent = {
  exception?: { values?: { type?: string; value?: string }[] };
  extra?: Record<string, unknown>;
  tags?: Record<string, string>;
  request?: { headers?: Record<string, string> } & Record<string, unknown>;
};

const envelopes: unknown[] = [];
const output: string[] = [];
let service: Service;
/** The app as production builds it, over the service's auth and database. */
let production: { url: string; close: () => Promise<void> };
let userId: string;
let jwt: string;
const WINDOW_MS = limits.SERVER_ERROR_EVENT_WINDOW * 1000;
/** The production app's reporter clock: each test starts a fresh window. */
let clock = 0;
beforeEach(() => {
  clock += WINDOW_MS;
});

beforeAll(async () => {
  for (const level of ['error', 'warn', 'log', 'info'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void output.push(format(...args)));
  }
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
  service = await startService();
  ({ id: userId, jwt } = await signUpTokens(service, 'pinned-user-470@example.com'));
  // startService's env helper sets NODE_ENV=test. Express reads NODE_ENV once,
  // when the app is built, and its default handler logs and answers by it.
  const before = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    const app = createApp(
      { auth: service.auth, db: service.db },
      { production: true, reportServerError: createServerErrorReporter({ now: () => clock }) }
    );
    expect(app.get('env')).toBe('production');
    production = await serveApp(app);
  } finally {
    process.env.NODE_ENV = before;
  }
}, 60_000);

afterAll(async () => {
  await production.close();
  await service.close();
  await Sentry.close();
  vi.restoreAllMocks();
});

/**
 * Every database call fails with `driverError()` until restored: the adapter's
 * query builder (so the error that leaves is the planted one, message and
 * all) and, beneath it, the client.
 */
function failDatabase(): () => void {
  const reject = () => Promise.reject(driverError());
  const raise = () => {
    throw driverError();
  };
  const db = service.db as unknown as Record<string, unknown>;
  const spies = [
    ...(['select', 'insert', 'update', 'delete', 'execute', 'transaction'] as const).map((method) =>
      vi.spyOn(db, method).mockImplementation(raise as never)
    ),
    vi.spyOn(service.client, 'query').mockImplementation(reject as never),
    vi.spyOn(service.client, 'exec').mockImplementation(reject as never),
    vi.spyOn(service.client, 'transaction').mockImplementation(reject as never),
  ];
  return () => spies.forEach((spy) => spy.mockRestore());
}

async function answerOf(res: Response) {
  return {
    status: res.status,
    contentType: res.headers.get('content-type'),
    location: res.headers.get('location'),
    setCookie: res.headers.get('set-cookie'),
    body: await res.text(),
  };
}

const EMPTY_500 = { status: 500, contentType: null, location: null, setCookie: null, body: '' };

/** The events and raw text sent, and the output written, while `run` ran. */
async function observe<T>(run: () => Promise<T>) {
  const envelopesBefore = envelopes.length;
  const outputBefore = output.length;
  const result = await run();
  await Sentry.flush(2000);
  const sent = envelopes.slice(envelopesBefore);
  const events = sent
    .flatMap((e) => (e as [unknown, [{ type: string }, CapturedEvent][]])[1])
    .filter(([header]) => header.type === 'event')
    .map(([, event]) => event);
  const text = JSON.stringify(sent);
  return {
    result,
    events,
    leakedToSentry: Object.entries(FIXTURES)
      .filter(([, value]) => text.includes(value))
      .map(([name]) => name),
    output: output.slice(outputBefore).join('\n'),
  };
}

/** The assertions every unexpected 5xx shares: one scrubbed event, and nothing raw in the event or the output. */
function expectOneScrubbedEvent(observed: Awaited<ReturnType<typeof observe>>, where: string) {
  expect(observed.events).toHaveLength(1);
  const [event] = observed.events;
  expect(event.tags?.['server-error']).toBe(where);
  expect(event.extra).toEqual({ suppressed: 0 });
  expect(event.exception?.values?.map(({ type, value }) => ({ type, value }))).toEqual([
    { type: 'Error', value: `${where} (code XX000)` },
  ]);
  expect(Object.keys(event.request ?? {}).sort()).toEqual(['headers', 'method', 'url']);
  for (const header of Object.keys(event.request?.headers ?? {})) expect(['content-type', 'host', 'user-agent']).toContain(header);
  expect(observed.leakedToSentry).toEqual([]);
  for (const raw of RAW_OUTPUT) expect(observed.output).not.toContain(raw);
  expect(observed.output).not.toMatch(STACK_FRAME);
  expect(observed.output).toContain('{ name: \'Error\', code: \'XX000\' }');
}

const probeHeaders = { authorization: `Bearer ${FIXTURES.bearer}`, cookie: `probe=${FIXTURES.cookie}` };

describe('an error raised in the router before the endpoint ran (rate limiter storage)', () => {
  it('GET /api/auth/get-session: the empty 500, one scrubbed event, no raw output', async () => {
    const restore = failDatabase();
    try {
      const observed = await observe(async () =>
        answerOf(await send(production.url, `/api/auth/get-session?probe=${FIXTURES.query}`, { headers: probeHeaders }))
      );
      expect(observed.result).toEqual(EMPTY_500);
      expectOneScrubbedEvent(observed, 'auth-router');
    } finally {
      restore();
    }
  });
});

describe('an error raised inside a Better Auth endpoint', () => {
  it('POST /api/auth/sign-in/email: the empty 500, one scrubbed event, no raw output', async () => {
    const restore = failDatabase();
    try {
      const observed = await observe(async () =>
        answerOf(
          await send(production.url, `/api/auth/sign-in/email?probe=${FIXTURES.query}`, {
            body: { email: `${FIXTURES.bodyEmail}@example.com`, password: STRONG_PASSWORD },
            headers: probeHeaders,
          })
        )
      );
      expect(observed.result).toEqual(EMPTY_500);
      expectOneScrubbedEvent(observed, 'auth-router');
    } finally {
      restore();
    }
  });
});

describe('a route that answers its own 500', () => {
  it('GET /api/account/me: the same JSON 500, one scrubbed event', async () => {
    const restore = failDatabase();
    try {
      const observed = await observe(async () => answerOf(await send(production.url, '/api/account/me', { bearer: jwt })));
      expect(observed.result).toEqual({
        status: 500,
        contentType: 'application/json; charset=utf-8',
        location: null,
        setCookie: null,
        body: '{"message":"Internal error"}',
      });
      expectOneScrubbedEvent(observed, 'account-me');
    } finally {
      restore();
    }
  });
});

describe('GET /health with the database down', () => {
  it('the same 503, one scrubbed event', async () => {
    const restore = failDatabase();
    try {
      const observed = await observe(async () => answerOf(await send(production.url, '/health')));
      expect(observed.result).toEqual({
        status: 503,
        contentType: 'application/json; charset=utf-8',
        location: null,
        setCookie: null,
        body: '{"status":"unavailable"}',
      });
      expectOneScrubbedEvent(observed, 'health');
    } finally {
      restore();
    }
  });
});

// Called directly with a stand-in for auth.handler: Better Auth makes a 5xx
// Response itself only for an APIError with a 5xx status, which no used route
// can be driven to here.
describe('authHandler', () => {
  it('passes a 5xx Response Better Auth made through untouched, and reports it with its status as the code', async () => {
    const reports: unknown[][] = [];
    const made = new Response('{"message":"x"}', { status: 503, headers: { 'content-type': 'application/json' } });
    const handler = authHandler(async () => made, (...args) => void reports.push(args));
    expect(await handler(new Request('http://localhost/api/auth/x'))).toBe(made);
    expect(reports).toHaveLength(1);
    const [where, err, logAs] = reports[0] as [string, Error & { code: number }, string];
    expect({ where, name: err.name, code: err.code, logAs }).toEqual({
      where: 'auth-router',
      name: 'APIError',
      code: 503,
      logAs: 'auth-router answered:',
    });
  });

  it('passes an answer under 500 through unreported, and answers a throw with the empty 500', async () => {
    const reports: unknown[][] = [];
    const ok = new Response(null, { status: 401 });
    expect(await authHandler(async () => ok, (...args) => void reports.push(args))(new Request('http://localhost/'))).toBe(ok);
    expect(reports).toEqual([]);
    const thrown = await authHandler(
      async () => {
        throw driverError();
      },
      (...args) => void reports.push(args)
    )(new Request('http://localhost/'));
    expect({ status: thrown.status, body: await thrown.text(), headers: [...thrown.headers.keys()] }).toEqual({
      status: 500,
      body: '',
      headers: [],
    });
    expect(reports.map(([where]) => where)).toEqual(['auth-router']);
  });
});

// Reached by an error a middleware or a route throws into Express's error
// chain (none does today); called directly, as Express calls it.
describe('unhandledError, the last Express middleware', () => {
  const call = (err: unknown) => {
    const next = vi.fn();
    unhandledError(createServerErrorReporter())(err, {} as never, {} as never, next);
    return next;
  };

  it('hands a 4xx error on to Express as it is, unreported', async () => {
    const err = Object.assign(new Error('request entity too large'), { status: 413 });
    const observed = await observe(async () => call(err));
    expect(observed.result.mock.calls).toEqual([[err]]);
    expect(observed.events).toEqual([]);
    expect(observed.output).toBe('');
  });

  it('reports a 5xx once and hands Express a scrubbed error with its status', async () => {
    const observed = await observe(async () => call(Object.assign(driverError(), { status: 503 })));
    // Called outside a request, so the event has no request to check.
    expect(observed.events).toHaveLength(1);
    expect(observed.events[0].tags?.['server-error']).toBe('express');
    expect(observed.events[0].exception?.values?.map(({ type, value }) => ({ type, value }))).toEqual([
      { type: 'Error', value: 'express (code XX000)' },
    ]);
    expect(observed.leakedToSentry).toEqual([]);
    for (const raw of RAW_OUTPUT) expect(observed.output).not.toContain(raw);
    expect(observed.output).toContain("{ name: 'Error', code: 'XX000' }");
    expect(observed.result).toHaveBeenCalledTimes(1);
    const [handed] = observed.result.mock.calls[0] as [Error & { status: number }];
    expect(handed.status).toBe(503);
    expect(handed.message).toBe('express (code XX000)');
    for (const raw of RAW_OUTPUT) expect(handed.stack).not.toContain(raw);
  });

  it('treats an error with no usable status as a 500', async () => {
    const observed = await observe(async () => call(driverError()));
    expect(observed.events).toHaveLength(1);
    const [handed] = observed.result.mock.calls[0] as [Error & { status: number }];
    expect(handed.status).toBe(500);
  });
});

describe('scrubbedError keeps call sites, never message text', () => {
  // The driver's own error classes, as installed: pg-protocol's DatabaseError
  // sets its name after super(), drizzle's DrizzleQueryError wraps it with the
  // query and its parameters in the message. V8 writes a stack's header when
  // the stack is first read, so it matches String(err) for both.
  const requireFromAuthPackage = createRequire(new URL('../../../packages/auth/package.json', import.meta.url));
  const { DrizzleQueryError } = requireFromAuthPackage('drizzle-orm/errors') as {
    DrizzleQueryError: new (query: string, params: unknown[], cause?: Error) => Error;
  };
  const { DatabaseError } = createRequire(requireFromAuthPackage.resolve('pg'))('pg-protocol') as {
    DatabaseError: new (message: string, length: number, name: string) => Error & { code?: string };
  };
  const pgError = () =>
    Object.assign(new DatabaseError(`duplicate key value\nDETAIL: Key (email)=(${PLANTED_EMAIL}) already exists.`, 100, 'error'), {
      code: '23505',
    });

  it.each([
    ['pg-protocol DatabaseError', pgError, 'error', '23505'],
    ['drizzle DrizzleQueryError over it', () => new DrizzleQueryError('select 1 where email = $1', [PLANTED_EMAIL], pgError()), 'Error', '23505'],
  ])('%s: the event has frames and no message text', (_name, make, name, code) => {
    const err = make();
    const { stack, message } = scrubbedError('probe', err);
    expect(message).toBe(`probe (code ${code})`);
    const lines = stack?.split('\n') ?? [];
    expect(lines[0]).toBe(`${name}: probe (code ${code})`);
    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines.slice(1)) expect(line).toMatch(/^ {4}at /);
    for (const raw of [PLANTED_EMAIL, 'duplicate key', 'DETAIL', 'select 1']) expect(stack).not.toContain(raw);
  });

  it('drops a message line shaped like a call site', () => {
    const forged = `    at forged (${PLANTED_EMAIL}:1:2)`;
    const err = Object.assign(new Error(`boom\n${forged}`), { code: 'XX000' });
    expect(err.stack).toContain(forged);
    const { stack } = scrubbedError('probe', err);
    expect(stack).not.toContain(PLANTED_EMAIL);
    expect(stack?.split('\n')[0]).toBe('Error: probe (code XX000)');
    expect(stack?.split('\n').slice(1).length).toBeGreaterThan(0);
  });

  it('keeps no frames when the stack does not start with the message it now has', () => {
    const err = new Error(`boom\n    at forged (${PLANTED_EMAIL}:1:2)`);
    // V8 formats the stack on first read, from the message at that moment.
    expect(err.stack).toContain(PLANTED_EMAIL);
    err.message = 'changed';
    expect(scrubbedError('probe', err).stack).toBe('Error: probe');
  });
});

describe('the floor on events: one per place per window, every 5xx still logged', () => {
  function recorder() {
    let now = 0;
    const sent: ServerErrorEvent[] = [];
    const report = createServerErrorReporter({ now: () => now, send: (event) => void sent.push(event) });
    return { report, sent, advance: (ms: number) => void (now += ms) };
  }

  it('50 failures at one place in one window are one event and 50 log lines; the next window carries suppressed: 49', () => {
    const { report, sent, advance } = recorder();
    const logsBefore = output.length;
    for (let i = 0; i < 50; i++) {
      report('auth-router', driverError());
      advance(WINDOW_MS / 100);
    }
    expect(sent.map(({ where, suppressed }) => ({ where, suppressed }))).toEqual([{ where: 'auth-router', suppressed: 0 }]);
    expect(output.slice(logsBefore)).toEqual(Array(50).fill("auth-router failed: { name: 'Error', code: 'XX000' }"));
    advance(WINDOW_MS);
    report('auth-router', driverError());
    expect(sent.map(({ where, suppressed }) => ({ where, suppressed }))).toEqual([
      { where: 'auth-router', suppressed: 0 },
      { where: 'auth-router', suppressed: 49 },
    ]);
    // The count is since the last event, so it starts over.
    advance(WINDOW_MS);
    report('auth-router', driverError());
    expect(sent.at(-1)?.suppressed).toBe(0);
  });

  it('logs under the label it is given, {name, code} only', () => {
    const { report } = recorder();
    const logsBefore = output.length;
    report('health', driverError(), 'health: auth database unreachable');
    expect(output.slice(logsBefore)).toEqual(["health: auth database unreachable { name: 'Error', code: 'XX000' }"]);
  });

  it('a different place in the same window still sends', () => {
    const { report, sent } = recorder();
    report('auth-router', driverError());
    report('auth-router', driverError());
    report('health', driverError());
    expect(sent.map(({ where, suppressed }) => ({ where, suppressed }))).toEqual([
      { where: 'auth-router', suppressed: 0 },
      { where: 'health', suppressed: 0 },
    ]);
  });

  it('sends what it sends scrubbed', () => {
    const { report, sent } = recorder();
    report('auth-router', driverError());
    expect(sent[0]?.error.message).toBe('auth-router (code XX000)');
    for (const raw of RAW_OUTPUT) expect(sent[0]?.error.stack).not.toContain(raw);
  });

  it('through the app: three failures in one window, three log lines, one event', async () => {
    const restore = failDatabase();
    try {
      const observed = await observe(async () => {
        const answers = [];
        for (let i = 0; i < 3; i++) answers.push(await answerOf(await send(production.url, '/api/auth/get-session')));
        return answers;
      });
      expect(observed.result).toEqual([EMPTY_500, EMPTY_500, EMPTY_500]);
      expect(observed.output.split('auth-router failed:')).toHaveLength(4);
      expect(observed.events).toHaveLength(1);
    } finally {
      restore();
    }
  });
});

// Pinned on the parent commit (c8ad218a): answers Better Auth makes itself
// pass through the wrapper as they were, and are not reported.
describe('answers that are not errors pass through unchanged, unreported', () => {
  it('401: GET /api/auth/token with no session', async () => {
    const observed = await observe(async () => answerOf(await send(production.url, '/api/auth/token')));
    expect(observed.result).toEqual({
      status: 401,
      contentType: 'application/json',
      location: null,
      setCookie: null,
      body: '{"message":"Unauthorized","code":"UNAUTHORIZED"}',
    });
    expect(observed.events).toEqual([]);
  });

  it('400: POST /api/auth/sign-in/email with an invalid email', async () => {
    const observed = await observe(async () =>
      answerOf(await send(production.url, '/api/auth/sign-in/email', { body: { email: 'not-an-email', password: STRONG_PASSWORD } }))
    );
    expect(observed.result).toEqual({
      status: 400,
      contentType: 'application/json',
      location: null,
      setCookie: null,
      body: '{"message":"Invalid email","code":"INVALID_EMAIL"}',
    });
    expect(observed.events).toEqual([]);
  });

  it('200: POST /api/auth/sign-in/email with the right password', async () => {
    const observed = await observe(async () => {
      const res = await send(production.url, '/api/auth/sign-in/email', {
        body: { email: 'pinned-user-470@example.com', password: STRONG_PASSWORD },
      });
      return { answer: await answerOf(res), cookies: res.headers.getSetCookie().map((c) => c.split('=')[0]) };
    });
    const { answer, cookies } = observed.result;
    expect({ status: answer.status, contentType: answer.contentType, location: answer.location }).toEqual({
      status: 200,
      contentType: 'application/json',
      location: null,
    });
    expect(cookies).toEqual(['better-auth.session_token']);
    const body = JSON.parse(answer.body) as { redirect: boolean; token: string; user: { id: string } };
    expect(Object.keys(body).sort()).toEqual(['redirect', 'token', 'user']);
    expect(body.redirect).toBe(false);
    expect(body.user.id).toBe(userId);
    expect(observed.events).toEqual([]);
  });
});

describe('the scans are live', () => {
  it('finds the planted email in an event that carries the raw error', async () => {
    const observed = await observe(async () => {
      Sentry.captureException(driverError());
    });
    expect(observed.events).toHaveLength(1);
    expect(observed.leakedToSentry).toEqual(['plantedEmail']);
  });

  it('finds the planted email, the better-call marker, the query and a stack frame in a raw print', async () => {
    const observed = await observe(async () => {
      console.error('# SERVER_ERROR: ', driverError());
    });
    for (const raw of RAW_OUTPUT) expect(observed.output).toContain(raw);
    expect(observed.output).toMatch(STACK_FRAME);
  });
});
