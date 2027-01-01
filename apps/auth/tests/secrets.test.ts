// RESEND_API_KEY and BETTER_AUTH_SECRET appear in no log line and no response
// body, and a user's JWT and session token appear in no log line (spec 300
// acceptance, "Password reset"; plan phase 5; owner amendment 2026-10-17).
// Every console call and every stdout/stderr write is captured while the
// service is driven through its success, refusal and failure paths, and every
// response body is kept; then each value is searched for in all of it. A
// one-time code, its stored form and its address get the same search (#483).
import { getEnv, resetEnvCache } from '@ansari/auth';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { setAuthEnv } from '../../../packages/auth/tests/helpers/auth-db';
import { accountRow, allowNextCode, codesMailedTo, outcome, storedCode, verify, wrongFor } from './helpers/email-code';
import { failStatement } from './helpers/hold';
import {
  BASE,
  send,
  signIn,
  signUp,
  signUpTokens,
  startService,
  STRONG_PASSWORD,
  type Service,
} from './helpers/service';

const RESEND_KEY = 're_test_key_at_least_20_chars';
const AUTH_SECRET = 'test-secret-at-least-32-characters-long-000';

const captured: string[] = [];
const bodies: string[] = [];
const restore: (() => void)[] = [];

function capture(): void {
  for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    const original = console[method];
    console[method] = (...args: unknown[]) => {
      captured.push(
        args
          .map((a) =>
            a instanceof Error
              ? `${a.name} ${a.message} ${a.stack}`
              : (JSON.stringify(a) ?? String(a))
          )
          .join(' ')
      );
    };
    restore.push(() => {
      console[method] = original;
    });
  }
  for (const stream of [process.stdout, process.stderr]) {
    const original = stream.write.bind(stream);
    stream.write = ((chunk: unknown, ...rest: unknown[]) => {
      captured.push(String(chunk));
      return (original as (...a: unknown[]) => boolean)(chunk, ...rest);
    }) as typeof stream.write;
    restore.push(() => {
      stream.write = original;
    });
  }
}

async function keep(res: Promise<Response>): Promise<Response> {
  const response = await res;
  bodies.push(await response.clone().text());
  bodies.push(JSON.stringify([...response.headers.entries()]));
  return response;
}

let service: Service;
let failingMail: Service;

// This hook's own deadline, above the config's 30 s (#292's value). Two
// services, each a pglite cold start plus the auth journal, took 27-53 s when
// the whole monorepo's tests ran at once on a shared machine (measured for
// spec 329; the #290/#292/#301 class). 100 s is about twice the observed max.
const SETUP_DEADLINE_MS = 100_000;

beforeAll(async () => {
  service = await startService();
  failingMail = await startService({
    mailer: async () => {
      throw new Error(`Resend refused: bad key ${RESEND_KEY} / ${AUTH_SECRET}`);
    },
  });
  capture();
}, SETUP_DEADLINE_MS);

afterAll(async () => {
  for (const undo of restore.reverse()) undo();
  await service.close();
  await failingMail.close();
});

describe('secrets in logs and bodies', () => {
  it('the test secrets are the ones the service runs with', () => {
    expect(getEnv().BETTER_AUTH_SECRET).toBe(AUTH_SECRET);
    expect(getEnv().RESEND_API_KEY).toBe(RESEND_KEY);
  });

  it("appear nowhere across the service's paths", async () => {
    const email = 'secrets@example.com';
    const user = await signUpTokens(service, email);
    const account = (base: string, path: string, method = 'GET', bearer?: string) =>
      keep(send(base, `/api/account${path}`, { method, bearer }));

    // The account endpoints: no token, a bad one, the session token, the real JWT.
    await account(service.publicUrl, '/me');
    await account(service.publicUrl, '/me', 'GET', 'not.a.jwt');
    await account(service.publicUrl, '/me', 'GET', user.sessionToken);
    await account(service.publicUrl, '/me', 'GET', user.jwt);
    await account(service.publicUrl, '', 'DELETE', 'not.a.jwt');
    await account(service.publicUrl, '/revoke-sessions', 'POST', user.sessionToken);
    await keep(send(service.publicUrl, '/api/auth/jwks'));
    await keep(send(service.publicUrl, '/nowhere'));
    // The removed hop's headers are ignored.
    await keep(
      send(service.publicUrl, `/internal/users/${user.id}/profile`, {
        headers: { 'x-ansari-internal-auth': AUTH_SECRET },
      })
    );

    // Reset: known, unknown, a bad token; a mailer that fails with both secrets in its error.
    await keep(send(service.publicUrl, '/api/auth/request-password-reset', { body: { email } }));
    await keep(
      send(service.publicUrl, '/api/auth/request-password-reset', {
        body: { email: 'nobody@example.com' },
      })
    );
    await keep(
      send(service.publicUrl, '/api/auth/reset-password', {
        body: { token: 'bad', newPassword: STRONG_PASSWORD },
      })
    );
    await keep(
      send(failingMail.publicUrl, '/api/auth/sign-up/email', {
        body: { email, password: STRONG_PASSWORD, name: 'X' },
      })
    );
    await keep(
      send(failingMail.publicUrl, '/api/auth/request-password-reset', { body: { email } })
    );
    await new Promise((r) => setTimeout(r, 50));

    // The account endpoints with a dead database (the 500 path), then the subject's own delete.
    const dead = await startService();
    const deadUser = await signUpTokens(dead, 'dead-db@example.com');
    await dead.client.close();
    await account(dead.publicUrl, '/me', 'GET', deadUser.jwt);
    await account(dead.publicUrl, '', 'DELETE', deadUser.jwt);
    await dead.close().catch(() => undefined);
    await account(service.publicUrl, '', 'DELETE', user.jwt);

    // Env validation with both secrets too short: the error names variables only.
    process.env.BETTER_AUTH_SECRET = 'short-better-auth-secret';
    process.env.RESEND_API_KEY = 're_short_key';
    resetEnvCache();
    let envError = '';
    try {
      getEnv();
    } catch (err) {
      envError = err instanceof Error ? err.message : String(err);
    }
    captured.push(envError);
    expect(envError).toContain('BETTER_AUTH_SECRET');
    expect(envError).not.toContain('short-better-auth-secret');
    expect(envError).not.toContain('re_short_key');
    setAuthEnv(BASE);

    // The capture saw the failure paths, so an empty search proves something.
    const logs = captured.join('\n');
    expect(logs).toContain('Password reset email failed:');
    expect(logs).toContain('account me failed:');
    expect(logs).toContain('account delete failed:');
    expect(bodies.length).toBeGreaterThan(30);

    for (const secret of [AUTH_SECRET, RESEND_KEY]) {
      expect(logs.includes(secret), `log carries ${secret.slice(0, 8)}…`).toBe(false);
      expect(
        bodies.some((b) => b.includes(secret)),
        `a body carries ${secret.slice(0, 8)}…`
      ).toBe(false);
    }
    for (const token of [user.jwt, user.sessionToken, deadUser.jwt]) {
      expect(logs.includes(token), `log carries a token ${token.slice(0, 8)}…`).toBe(false);
    }
    expect(logs.includes(email)).toBe(false);
  });
});

describe('one-time codes in logs (#483)', () => {
  it('no code, no stored form of one and no address is logged on any path', async () => {
    const from = captured.length;
    const email = 'code-log-marker@example.com';
    const coded = await startService({ emailVerificationRequired: true });
    const codes: string[] = [];
    const stored: string[] = [];
    const note = async () => {
      codes.splice(0, codes.length, ...codesMailedTo(coded, email));
      const value = (await storedCode(coded, email))?.split(':')[0];
      if (value) stored.push(value);
    };
    // A driver error as it comes: its message holds the query's parameters.
    const driverError = () =>
      Object.assign(new Error(`Failed query, params: ${email}, ${codes.at(-1)}, ${stored.at(-1)}`), { code: '57014' });
    try {
      expect((await signUp(coded, email)).status).toBe(200);
      await note();
      expect(await outcome(verify(coded, email, wrongFor(codes[0] ?? '')))).toEqual([400, 'INVALID_OTP']);

      // The database fails while a code is stored, and while sessions are ended.
      const insert = failStatement(coded.client, /^insert into "auth"\."verification"/, driverError());
      await allowNextCode(coded, email);
      expect(await outcome(signIn(coded, email, STRONG_PASSWORD))).toEqual([403, 'EMAIL_NOT_VERIFIED']);
      expect(insert.failed()).toBe(true);
      await allowNextCode(coded, email);
      await signIn(coded, email, STRONG_PASSWORD);
      await note();
      const end = failStatement(coded.client, /^delete from "auth"\."session"/, driverError());
      expect((await verify(coded, email, codes.at(-1) ?? '')).status).toBe(500);
      expect(end.failed()).toBe(true);

      await allowNextCode(coded, email);
      await signIn(coded, email, STRONG_PASSWORD);
      await note();
      expect((await verify(coded, email, codes.at(-1) ?? '')).status).toBe(200);
      expect((await accountRow(coded, email))?.email_verified).toBe(true);
    } finally {
      await coded.close();
    }

    // A mail that fails, with the whole mail in its error.
    const unsent: string[] = [];
    const failing = await startService({
      emailVerificationRequired: true,
      mailer: async ({ to, html }) => {
        unsent.push(/>(\d{6})<\/p>/.exec(html)?.[1] ?? '');
        throw new Error(`refused ${to}: ${html}`);
      },
    });
    try {
      expect((await signUp(failing, email)).status).toBe(200);
      stored.push((await storedCode(failing, email))?.split(':')[0] ?? '');
      await new Promise((r) => setTimeout(r, 50));
    } finally {
      await failing.close();
      setAuthEnv(BASE);
    }

    const logs = captured.slice(from).join('\n');
    // Each failure was logged, so an empty search proves something.
    expect(logs).toContain('Confirmation code email failed:');
    expect(logs).toContain('auth-router failed:');
    expect(logs).toContain('57014');
    expect([codes.length, unsent.length]).toEqual([3, 1]);
    expect(stored.length).toBeGreaterThanOrEqual(4);
    for (const value of [...codes, ...unsent]) {
      expect(value).toMatch(/^\d{6}$/);
      // As a number of its own: a time in milliseconds may hold any six digits.
      expect(new RegExp(`(?<!\\d)${value}(?!\\d)`).test(logs), 'a log line carries a code').toBe(false);
    }
    for (const value of stored) {
      expect(value.length).toBe(43);
      expect(logs.includes(value), 'a log line carries a stored code').toBe(false);
    }
    expect(logs.includes(email), 'a log line carries the address').toBe(false);
  }, 100_000);
});
