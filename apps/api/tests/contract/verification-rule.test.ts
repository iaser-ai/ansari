import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { LEGACY_DETAIL } from '@/lib/auth-service/legacy';
import { recordSessionInserts, verify } from '../../../auth/tests/helpers/email-code';
import { createHarness, type ContractHarness, type MockState } from './harness';

// The old clients while apps/auth's verification rule is on (#483): the real
// `/v2/users` routes over the real apps/auth. The frozen suite beside this one
// runs the same routes with the rule off. Answers the real service never gives
// are in tests/auth/auth-service-client.test.ts, against a stub.

const h = vi.hoisted((): MockState => ({ db: null, sentEmails: [] }));

vi.mock('@/lib/db/index', () => ({
  get db() {
    return h.db;
  },
  closeDb: async () => {},
}));

const PASSWORD = 'Correct-Horse-Battery-9';
const NEW_PASSWORD = 'Fresh-Lantern-Orchard-4';
const NOT_VERIFIED = { status: 403, body: { detail: LEGACY_DETAIL.emailNotVerified } };
const TOKENS = {
  status: 200,
  body: { status: 'success', access_token: expect.any(String), refresh_token: expect.any(String), token_type: 'bearer' },
};

let harness: ContractHarness;
/** Every session row ever written, one deleted again included. */
let sessionsEverMade: () => Promise<number>;

beforeAll(async () => {
  harness = await createHarness(h, { emailVerificationRequired: true });
  sessionsEverMade = await recordSessionInserts(harness.authService().client);
});

afterAll(async () => {
  await harness.close();
});

beforeEach(async () => {
  await harness.setVerificationRequired(true);
  await harness.reset();
});

const register = (email: string, password = PASSWORD) => harness.call('register', { body: { email, password } });
const login = (email: string, password = PASSWORD) => harness.call('login', { body: { email, password } });

async function refreshStatus(token: string): Promise<number> {
  return (await harness.call('refresh_token', { body: { refresh_token: token } })).status;
}

const tokensOf = (res: { body: unknown }) => res.body as { access_token: string; refresh_token: string };

/** The code in the newest mail to `email` that carries one. */
async function mailedCode(email: string): Promise<string> {
  return vi.waitFor(() => {
    const codes = harness.sentEmails().flatMap((mail) => (mail.to === email ? (/>(\d{6})<\/p>/.exec(mail.html)?.[1] ?? []) : []));
    const code = codes.at(-1);
    if (!code) throw new Error('no code was mailed to this address');
    return code;
  });
}

describe('an account whose address is not confirmed', () => {
  it('registers and logs in to the same 403, which says what to do, and no session is made', async () => {
    const before = await sessionsEverMade();
    expect(await register('new@example.com')).toMatchObject(NOT_VERIFIED);
    expect(await login('new@example.com')).toMatchObject(NOT_VERIFIED);
    expect(await sessionsEverMade()).toBe(before);
    expect(LEGACY_DETAIL.emailNotVerified).toContain('new Ansari app');
  });

  it('gets no app row at the registration, and one when it logs in after confirming', async () => {
    const res = await harness.call('register', {
      body: { email: 'later@example.com', password: PASSWORD, first_name: 'Amina', last_name: 'Khan' },
      headers: { 'X-Ansari-Client': 'askansari-android' },
    });
    expect(res.status).toBe(403);
    expect(await harness.appUser('later@example.com')).toBeUndefined();

    const code = await mailedCode('later@example.com');
    expect((await verify(harness.authService(), 'later@example.com', code)).status).toBe(200);
    expect(await login('later@example.com')).toMatchObject({
      status: 200,
      body: { status: 'success', first_name: 'Amina', last_name: 'Khan' },
    });
    expect(await harness.appUser('later@example.com')).toMatchObject({
      first_name: 'Amina',
      last_name: 'Khan',
      registered_via: 'askansari-android',
    });
  });

  it('a wrong password and an unknown address still get the one generic 401', async () => {
    await register('new@example.com');
    const refused = { status: 401, body: { detail: LEGACY_DETAIL.invalidCredentials } };
    expect(await login('new@example.com', 'not-the-password')).toMatchObject(refused);
    expect(await login('nobody@example.com')).toMatchObject(refused);
  });

  it('registering it again is the identical 409', async () => {
    await register('new@example.com');
    expect(await register('new@example.com')).toMatchObject({ status: 409, body: { detail: LEGACY_DETAIL.emailTaken } });
  });

  it('logs in after a password reset through the old routes, which proves the address', async () => {
    await register('reset@example.com');
    await harness.call('request_password_reset', { body: { email: 'reset@example.com' } });
    const token = await harness.awaitResetToken('reset@example.com');
    const reset = await harness.call('reset_password', { body: { reset_token: token, new_password: NEW_PASSWORD } });
    expect(reset.status).toBe(200);
    expect((await login('reset@example.com', NEW_PASSWORD)).status).toBe(200);
  });
});

it('a verified account logs in as today', async () => {
  await harness.seedUser({ email: 'known@example.com', password: PASSWORD, firstName: 'Omar' });
  expect(await login('known@example.com')).toMatchObject({ status: 200, body: { ...TOKENS.body, first_name: 'Omar' } });
});

describe("an old client's guest notices nothing", () => {
  it.each(['guest_abc123def4@ansari.chat', 'guest_abc123def4@askansari.ai', 'Guest_ABC123def4@askansari.ai'])(
    '%s registers, is known, refreshes and returns; no code is mailed',
    async (email) => {
      const registered = await register(email);
      expect(registered).toMatchObject(TOKENS);
      expect(Object.keys(registered.body as object).sort()).toEqual(Object.keys(TOKENS.body).sort());
      const { access_token, refresh_token } = tokensOf(registered);
      expect(await harness.appUser(email)).toBeDefined();
      expect((await harness.call('me.get', { token: access_token })).status).toBe(200);
      expect(await refreshStatus(refresh_token)).toBe(200);
      expect((await login(email)).status).toBe(200);
      expect(harness.sentEmails()).toEqual([]);
    }
  );
});

it('the rule goes on and off under a signed-in, unconfirmed person', async () => {
  const email = 'through@example.com';
  await harness.setVerificationRequired(false);
  expect(await register(email)).toMatchObject(TOKENS);
  const { refresh_token } = tokensOf(await login(email));

  await harness.setVerificationRequired(true);
  harness.expireAccessToken();
  expect(await refreshStatus(refresh_token)).toBe(200);
  expect(await login(email)).toMatchObject(NOT_VERIFIED);
  expect(await refreshStatus(refresh_token)).toBe(200);

  await harness.setVerificationRequired(false);
  expect((await login(email)).status).toBe(200);
});
