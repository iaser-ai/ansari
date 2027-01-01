// Issue #333: Sentry's request-data integration attaches the in-flight
// request's body, headers, cookies and query string to an alert event raised
// while that request is handled, here the sign-in that crosses a threshold.
// Production-shaped: default integrations on, only the transport replaced. Its
// own file: the Console integration patches `console` process-wide.
//
// Assertions name which fixture leaked, never its value. `console.warn` is a
// no-op here (installed before the first init, so the Console integration
// still records it as a breadcrumb): the probe's log line carries a fixture.
import * as Sentry from '@sentry/node';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

import { limits } from '@ansari/auth';

import {
  FAILED_SIGN_IN_MESSAGE,
  LIST_WALK_MESSAGE,
  SERVICE_SENTRY_OPTIONS,
  sendFailedSignInAlert,
  sendListWalkAlert,
} from '../src/alerts';
import { codeMailedTo, verify } from './helpers/email-code';
import { failStatement } from './helpers/hold';
import { send, signUp, startService } from './helpers/service';
import type { FailedSignInAlert } from '../src/alerts';

const FIXTURES = {
  password: 'ProbePasswordMarker-123',
  emailInBody: 'probe-mailbox-marker',
  bearer: 'SESSIONTOKENMARKER',
  cookie: 'COOKIEVALUEMARKER',
  query: 'QUERYVALUEMARKER',
  logLine: 'LOGLINEMARKER',
};

type CapturedEvent = { message?: string; request?: { headers?: Record<string, string> } & Record<string, unknown> };

beforeAll(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterAll(async () => {
  await Sentry.close();
  vi.restoreAllMocks();
});

/**
 * A log line that names a user, written in the request before the alert, as
 * the WhatsApp exchange's ineligible-user line is (#331): only the breadcrumb
 * options keep it out of the event.
 */
function failedSignInAlertAfterALogLine(alert: FailedSignInAlert): void {
  console.warn('probe: a log line that names a user', FIXTURES.logLine);
  sendFailedSignInAlert(alert);
}

/**
 * Walk LIST_WALK_ALERT.distinctEmails emails to their per-email lock: that
 * crosses SIGN_IN_FAILED_ALERT on the way and the list-walk threshold at the
 * end, so each alert fires once, inside a sign-in request.
 */
async function captureAlertEnvelopes(options: Sentry.NodeOptions) {
  const envelopes: unknown[] = [];
  Sentry.init({
    dsn: 'https://public@o0.ingest.sentry.io/0',
    environment: 'test',
    ...options,
    transport: () => ({
      send: async (envelope) => {
        envelopes.push(envelope);
        return {};
      },
      flush: async () => true,
    }),
  });
  const service = await startService({ alert: sendListWalkAlert, failedSignInAlert: failedSignInAlertAfterALogLine });
  try {
    await signUp(service, `${FIXTURES.emailInBody}@example.com`);
    for (let i = 0; i < limits.LIST_WALK_ALERT.distinctEmails; i++) {
      for (let n = 0; n < limits.SIGN_IN_PER_EMAIL.max; n++) {
        await send(service.publicUrl, `/api/auth/sign-in/email?probe=${FIXTURES.query}`, {
          body: { email: `${FIXTURES.emailInBody}-${i}@example.com`, password: FIXTURES.password },
          headers: {
            authorization: `Bearer ${FIXTURES.bearer}`,
            cookie: `probe=${FIXTURES.cookie}`,
          },
        });
      }
    }
    await Sentry.flush(2000);
  } finally {
    await service.close();
    await Sentry.close();
  }
  const events = envelopes
    .flatMap((e) => (e as [unknown, [{ type: string }, CapturedEvent][]])[1])
    .filter(([header]) => header.type === 'event')
    .map(([, event]) => event);
  const text = JSON.stringify(envelopes);
  const leaked = Object.entries(FIXTURES)
    .filter(([, value]) => text.includes(value))
    .map(([name]) => name);
  return { events, leaked };
}

it('a failed-sign-in alert event carries no password, no email from the body and no Authorization header', async () => {
  const { events, leaked } = await captureAlertEnvelopes(SERVICE_SENTRY_OPTIONS);
  expect(events.map((e) => e.message).sort()).toEqual([FAILED_SIGN_IN_MESSAGE, LIST_WALK_MESSAGE].sort());
  for (const event of events) {
    expect(Object.keys(event.request ?? {}).sort()).toEqual(['headers', 'method', 'url']);
    expect(Object.keys(event.request?.headers ?? {}).sort()).toEqual(['content-type', 'host', 'user-agent']);
    expect(event.request?.method).toBe('POST');
    expect(event.request?.url).toMatch(/\/api\/auth\/sign-in\/email$/);
  }
  expect(leaked).toEqual([]);
}, 120_000);

it('negative control: without the scrub, the same alert events carry the body, headers, cookies and query', async () => {
  const { events, leaked } = await captureAlertEnvelopes({ ...SERVICE_SENTRY_OPTIONS, beforeSend: undefined });
  expect(events).toHaveLength(2);
  for (const event of events) {
    expect(Object.keys(event.request ?? {})).toEqual(expect.arrayContaining(['data', 'headers']));
  }
  // The log line is a breadcrumb, which the breadcrumb options still drop.
  expect(leaked.sort()).toEqual(Object.keys(FIXTURES).filter((name) => name !== 'logLine').sort());
}, 120_000);

it('negative control: with breadcrumbs on, the alert event carries the log line', async () => {
  const breadcrumbsOn = { ...SERVICE_SENTRY_OPTIONS, maxBreadcrumbs: undefined, beforeBreadcrumb: undefined };
  const { leaked } = await captureAlertEnvelopes(breadcrumbsOn);
  expect(leaked).toContain('logLine');
}, 120_000);

it("leaves Sentry's data collection at its private defaults", async () => {
  Sentry.init({ dsn: 'https://public@o0.ingest.sentry.io/0', environment: 'test', ...SERVICE_SENTRY_OPTIONS });
  try {
    expect(Sentry.getClient()?.getDataCollectionOptions()).toMatchObject({
      userInfo: false,
      httpBodies: [],
      genAI: { inputs: false, outputs: false },
      databaseQueryData: false,
    });
  } finally {
    await Sentry.close();
  }
});

// #466, S7: an event raised while POST /sign-in/social is handled. The probe is
// the Google role line's writer, which runs inside the request, after the
// token verified: it raises one Sentry message there.
async function captureSocialSignInEvents(options: Sentry.NodeOptions) {
  const { GOOGLE_JWKS_URL } = await import('../../../packages/auth/src/social/jwks-cache');
  const helpers = await import('../../../packages/auth/tests/social/helpers');
  const envelopes: unknown[] = [];
  Sentry.init({
    dsn: 'https://public@o0.ingest.sentry.io/0',
    environment: 'test',
    ...options,
    transport: () => ({
      send: async (envelope) => {
        envelopes.push(envelope);
        return {};
      },
      flush: async () => true,
    }),
  });
  helpers.setSocialEnv();
  const key = await helpers.testKey('g1');
  const endpoints = new helpers.KeyEndpoints();
  endpoints.sets.set(GOOGLE_JWKS_URL, [key.jwk]);
  const service = await startService({
    socialDeps: { fetch: endpoints.fetch, logRole: () => Sentry.captureMessage('probe: social sign-in') },
  });
  const claims = helpers.googleClaims({ email: `${FIXTURES.emailInBody}-social@gmail.com`, given_name: 'ProbeGivenMarker', family_name: 'ProbeFamilyMarker' });
  const token = await helpers.signToken(claims, { key });
  try {
    const res = await send(service.publicUrl, `/api/auth/sign-in/social?src=askansari-web`, {
      body: { provider: 'google', idToken: { token, nonce: helpers.NONCE } },
    });
    expect(res.status).toBe(200);
    await Sentry.flush(2000);
  } finally {
    helpers.clearSocialEnv();
    await service.close();
    await Sentry.close();
  }
  const events = envelopes
    .flatMap((e) => (e as [unknown, [{ type: string }, CapturedEvent][]])[1])
    .filter(([header]) => header.type === 'event')
    .map(([, event]) => event);
  const text = JSON.stringify(envelopes);
  const secrets = { token, nonce: helpers.NONCE, email: FIXTURES.emailInBody, givenName: 'ProbeGivenMarker', familyName: 'ProbeFamilyMarker' };
  const leaked = Object.entries(secrets)
    .filter(([, value]) => text.includes(value))
    .map(([name]) => name);
  return { events, leaked };
}

it('#466 S7: an event raised inside a social sign-in carries no token, nonce, email or name', async () => {
  const { events, leaked } = await captureSocialSignInEvents(SERVICE_SENTRY_OPTIONS);
  expect(events.map((e) => e.message)).toEqual(['probe: social sign-in']);
  expect(event0Keys(events)).toEqual(['headers', 'method', 'url']);
  expect(leaked).toEqual([]);
});

it('#466 S7 negative control: without the scrub, the same event carries the body', async () => {
  const { leaked } = await captureSocialSignInEvents({ ...SERVICE_SENTRY_OPTIONS, beforeSend: undefined });
  expect(leaked).toEqual(expect.arrayContaining(['token', 'nonce']));
});

// #483: an event raised while a code is being verified. The database fails as
// the sessions are ended, which the service's own reporter sends.
async function captureVerifyEvents(options: Sentry.NodeOptions) {
  const envelopes: unknown[] = [];
  Sentry.init({
    dsn: 'https://public@o0.ingest.sentry.io/0',
    environment: 'test',
    ...options,
    transport: () => ({
      send: async (envelope) => {
        envelopes.push(envelope);
        return {};
      },
      flush: async () => true,
    }),
  });
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  const service = await startService({ emailVerificationRequired: true });
  const email = `${FIXTURES.emailInBody}-code@example.com`;
  let code = '';
  try {
    await signUp(service, email);
    code = codeMailedTo(service, email);
    const params = Object.assign(new Error(`Failed query, params: ${email}, ${code}`), { code: '57014' });
    const end = failStatement(service.client, /^delete from "auth"\."session"/, params);
    const res = await verify(service, email, code, { bearer: FIXTURES.bearer, headers: { cookie: `probe=${FIXTURES.cookie}` } });
    expect([res.status, await res.text()]).toEqual([500, '']);
    expect(end.failed()).toBe(true);
    await Sentry.flush(2000);
  } finally {
    await service.close();
    await Sentry.close();
    logged.mockRestore();
  }
  const events = envelopes
    .flatMap((e) => (e as [unknown, [{ type: string }, CapturedEvent][]])[1])
    .filter(([header]) => header.type === 'event')
    .map(([, event]) => event);
  // The code as JSON holds it, in a string: bare, six digits may be part of a time.
  const text = JSON.stringify(events);
  const bodies = JSON.stringify(events.map((event) => event.request?.data ?? null));
  const leaked = [
    ...(new RegExp(`(?<!\\d)${code}(?!\\d)`).test(text) ? ['code'] : []),
    ...(text.includes(FIXTURES.emailInBody) ? ['email'] : []),
  ];
  return { events, leaked, bodyHasCode: bodies.includes(code) };
}

it('#483: an event raised inside a verification carries no code and no email', async () => {
  const { events, leaked } = await captureVerifyEvents(SERVICE_SENTRY_OPTIONS);
  expect(events).toHaveLength(1);
  expect(event0Keys(events)).toEqual(['headers', 'method', 'url']);
  expect(events[0]?.request?.url).toMatch(/\/api\/auth\/email-otp\/verify-email$/);
  expect(leaked).toEqual([]);
});

it('#483 negative control: without the scrub, the same event carries the code and the email', async () => {
  const { leaked, bodyHasCode } = await captureVerifyEvents({ ...SERVICE_SENTRY_OPTIONS, beforeSend: undefined });
  expect(leaked).toEqual(['code', 'email']);
  expect(bodyHasCode).toBe(true);
});

function event0Keys(events: CapturedEvent[]): string[] {
  return Object.keys(events[0]?.request ?? {}).sort();
}
