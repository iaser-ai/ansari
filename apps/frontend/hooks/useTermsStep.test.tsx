// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { focusManager, onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';

/**
 * The agreement logic (#484) under the real session provider, transport,
 * query client and schemas. Only `fetch`, the device's storage and the clock
 * are stand-ins, so an account change or a token refresh here is the app's own.
 */

vi.mock('@/lib/auth/store', () => ({
  loadSession: vi.fn(async () => null),
  saveSession: vi.fn(async () => {}),
  clearSession: vi.fn(async () => {}),
  loadGuestCredentials: vi.fn(async () => null),
  saveGuestCredentials: vi.fn(async () => {}),
}));
vi.mock('@/lib/auth/providers/google', () => ({ clearGoogleAccount: vi.fn(async () => {}) }));
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} },
}));

import { TERMS } from '@/constants/legal';
import { useTermsStep } from '@/hooks/useTermsStep';
import { AuthProvider, useAuth } from '@/lib/auth/context';
import { loadSession } from '@/lib/auth/store';
import { ApiError, setBaseUrl } from '@/vendor/api-client-react/custom-fetch';

const VERSION = TERMS.effectiveDate;
const NOT_AGREED = { current_version: VERSION, accepted: false, accepted_at: null };
const AGREED = { current_version: VERSION, accepted: true, accepted_at: '2026-12-24T00:00:00.000Z' };
const OTHER_VERSION = { ...NOT_AGREED, current_version: '2027-01-01' };

type Reply = () => Response | Promise<Response>;
const json =
  (body: unknown, status = 200): Reply =>
  () =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const never: Reply = () => new Promise<never>(() => {});
const offline: Reply = () => Promise.reject(new TypeError('Failed to fetch'));

/** A reply given when the test says so. */
function held(reply: Reply): { reply: Reply; release: () => void } {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  return { reply: () => gate.then(reply), release };
}

type Call = { route: string; bearer: string | null; body: unknown };
let calls: Call[] = [];
/** The replies for each route in order; the last one repeats. */
let replies: Record<string, Reply[]> = {};
const sent = (route: string) => calls.filter((call) => call.route === route);

const GET = 'GET /api/v2/terms/acceptance';
const POST = 'POST /api/v2/terms/acceptance';
/** Two tokens of one account, as a refresh gives them. */
const jwtOf = (turn: number) => `h.${btoa(JSON.stringify({ sub: 'amina', turn }))}.s`;
const JWT_FIRST = jwtOf(0);
const JWT_FRESH = jwtOf(1);
const TOKEN = 'GET /api/auth/token';
const SIGN_IN = 'POST /api/auth/sign-in/email';
const SIGN_UP = 'POST /api/auth/sign-up/email';
const SIGN_OUT = 'POST /api/auth/sign-out';

const account = (token: string): Reply => json({ token, user: { id: token } });

beforeEach(() => {
  // The browser remembers the sessions that ended (#535), and each case is a browser of its own.
  localStorage.clear();
  vi.useFakeTimers();
  setBaseUrl('https://api.test');
  calls = [];
  initial = undefined;
  replies = {
    [GET]: [json(NOT_AGREED)],
    [POST]: [json(AGREED)],
    [TOKEN]: [json({ token: JWT_FRESH })],
    [SIGN_UP]: [account('guest')],
    [SIGN_IN]: [account('second')],
    [SIGN_OUT]: [json({ success: true })],
  };
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
    const route = `${init.method} ${new URL(url).pathname}`;
    const queue = replies[route];
    if (!queue) throw new Error(`No reply for ${route}`);
    calls.push({
      route,
      bearer: new Headers(init.headers).get('authorization')?.replace('Bearer ', '') ?? null,
      body: init.body ? JSON.parse(init.body as string) : null,
    });
    const reply = queue.length > 1 ? queue.shift()! : queue[0]!;
    // As the platform's fetch does, an abort rejects the request.
    return new Promise((resolve, reject) => {
      const abort = () => reject(new DOMException('Aborted', 'AbortError'));
      if (init.signal?.aborted) return abort();
      init.signal?.addEventListener('abort', abort);
      Promise.resolve(reply()).then(resolve, reject);
    });
  });
  vi.mocked(loadSession).mockResolvedValue({
    accessToken: JWT_FIRST,
    sessionToken: 'first',
    firstName: 'A',
    lastName: 'B',
    isGuest: false,
  });
});

afterEach(() => {
  cleanup();
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
  setVisibility('visible');
  vi.useRealTimers();
  vi.unstubAllGlobals();
  setBaseUrl(null);
});

let step!: ReturnType<typeof useTermsStep>;
let auth!: ReturnType<typeof useAuth>;
let mounted: string[] = [];
const onGaveUp = vi.fn();

/** An answer the server has already given, while set. */
let initial: typeof AGREED | typeof NOT_AGREED | undefined;

function Step({ account: name }: { account: string }) {
  step = useTermsStep({ onGaveUp, initial });
  React.useEffect(() => {
    mounted.push(name);
  }, [name]);
  return null;
}

function Host() {
  auth = useAuth();
  const token = auth.session?.sessionToken;
  return token ? <Step key={token} account={token} /> : null;
}

/**
 * Runs `work`, then the clock. `act` holds renders back until it ends, so
 * what a render starts (a mount's first read) needs a further turn each time.
 */
async function during(work: () => void, ms = 5) {
  await act(async () => {
    work();
    await vi.advanceTimersByTimeAsync(ms);
  });
  for (let turn = 0; turn < 4; turn += 1) {
    await act(() => vi.advanceTimersByTimeAsync(1));
  }
}
const pass = (ms = 5) => during(() => {}, ms);

async function open() {
  mounted = [];
  onGaveUp.mockReset();
  // The app's retry rule (app/_layout.tsx).
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        retry: (count, error) => {
          if (error instanceof ZodError) return false;
          if (error instanceof ApiError && error.status >= 400 && error.status < 500) return false;
          return count < 2;
        },
      },
    },
  });
  render(
    <QueryClientProvider client={client}>
      <AuthProvider>
        <Host />
      </AuthProvider>
    </QueryClientProvider>,
  );
  await pass();
}

/** Taps "I agree" without waiting for the answer. */
const tap = () => during(() => void step.agree());

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
}

/** Leaves the app and comes back, as a tab or a phone app does. */
async function returnToFront() {
  for (const state of ['hidden', 'visible'] as const) {
    setVisibility(state);
    await during(() => document.dispatchEvent(new Event('visibilitychange', { bubbles: true })));
  }
}

describe('whether the step is needed', () => {
  it('not agreed: needed, once the server has answered', async () => {
    const answer = held(json(NOT_AGREED));
    replies[GET] = [answer.reply];
    await open();
    expect(step).toMatchObject({ needed: false, busy: false, failed: false });
    answer.release();
    await pass();
    expect(step.needed).toBe(true);
    expect(sent(GET)).toHaveLength(1);
    expect(sent(GET)[0]!.bearer).toBe(JWT_FIRST);
  });

  it('agreed: not needed, and not asked again on return', async () => {
    replies[GET] = [json(AGREED)];
    await open();
    expect(step.needed).toBe(false);
    await returnToFront();
    expect(sent(GET)).toHaveLength(1);
  });

  it.each([
    ['newer', '2027-01-01'],
    ['older', '2025-01-01'],
  ])('a server version %s than this build: not needed, and asked again on return', async (_l, version) => {
    replies[GET] = [json({ ...NOT_AGREED, current_version: version })];
    await open();
    expect(step.needed).toBe(false);
    await returnToFront();
    expect(sent(GET)).toHaveLength(2);
    expect(step.needed).toBe(false);
  });

  it.each([
    ['404 from an API without the route', json({ detail: 'Not Found' }, 404), 1],
    ['a body of the wrong shape', json({ accepted: 'no' }), 1],
    ['500', json({ detail: 'Failed' }, 500), 3],
    ['offline', offline, 3],
  ])('%s: not needed, tried as the app does, then needed when readable on return', async (_l, reply, tries) => {
    replies[GET] = [reply];
    await open();
    await pass(10_000);
    expect(step.needed).toBe(false);
    expect(sent(GET)).toHaveLength(tries);

    replies[GET] = [json(NOT_AGREED)];
    await returnToFront();
    expect(step.needed).toBe(true);
  });

  it('a server that never answers is given up on after three ten-second tries', async () => {
    replies[GET] = [never];
    await open();
    await pass(34_000);
    expect(step.needed).toBe(false);
    expect(sent(GET)).toHaveLength(3);
    await pass(60_000);
    expect(sent(GET)).toHaveLength(3);
  });

  it('a read that fails on return leaves a step that was showing', async () => {
    await open();
    replies[GET] = [json({ detail: 'Failed' }, 500)];
    await returnToFront();
    await pass(10_000);
    expect(step.needed).toBe(true);
  });

  it('agreement given on another device clears the step on return', async () => {
    await open();
    expect(step.needed).toBe(true);
    replies[GET] = [json(AGREED)];
    await returnToFront();
    expect(step.needed).toBe(false);
  });

  it("react-query's own focus and reconnect refetches never read it", async () => {
    await open();
    expect(sent(GET)).toHaveLength(1);
    await during(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
    });
    expect(sent(GET)).toHaveLength(1);
  });
});

describe('an answer already given, and one asked for', () => {
  it.each([
    ['agreed', AGREED, false],
    ['not agreed', NOT_AGREED, true],
  ])('%s: taken as it is, with no read', async (_l, answer, needed) => {
    initial = answer;
    await open();
    expect(step).toMatchObject({ status: answer, needed });
    expect(sent(GET)).toEqual([]);
  });

  it('a read joins the one in flight, and says whether a status is known', async () => {
    const answer = held(json(AGREED));
    replies[GET] = [answer.reply];
    await open();
    let known: boolean | undefined;
    await during(() => void step.read().then((value) => (known = value)));
    expect(known).toBeUndefined();
    answer.release();
    await pass();
    expect(known).toBe(true);
    expect(sent(GET)).toHaveLength(1);
  });

  it('a read that fails says so', async () => {
    replies[GET] = [json({ detail: 'Not Found' }, 404)];
    await open();
    let known: boolean | undefined;
    await during(() => void step.read().then((value) => (known = value)));
    expect(known).toBe(false);
  });
});

describe('I agree', () => {
  it('success: busy until the answer, then gone, and not asked again', async () => {
    const answer = held(json(AGREED));
    replies[POST] = [answer.reply];
    await open();
    await tap();
    expect(step).toMatchObject({ needed: true, busy: true });
    expect(sent(POST)[0]!.body).toEqual({ version: VERSION });
    answer.release();
    await pass();
    expect(step).toMatchObject({ needed: false, busy: false, failed: false });
    await returnToFront();
    expect(sent(GET)).toHaveLength(1);
    expect(onGaveUp).not.toHaveBeenCalled();
  });

  it.each([
    ['500', json({ detail: 'Failed' }, 500)],
    ['offline', offline],
    ['422', json({ detail: 'Invalid terms version' }, 422)],
    ['a body of the wrong shape', json({})],
    ['a 200 that does not say accepted', json(NOT_AGREED)],
  ])('%s: the step stays with an error, and the next try can succeed', async (_l, reply) => {
    replies[POST] = [reply, json(AGREED)];
    await open();
    await tap();
    expect(step).toMatchObject({ needed: true, busy: false, failed: true });
    expect(sent(POST)).toHaveLength(1);
    await tap();
    expect(step).toMatchObject({ needed: false, busy: false, failed: false });
    expect(onGaveUp).not.toHaveBeenCalled();
  });

  it('a second failure closes the step and says so once; the next answer opens it with the count at zero', async () => {
    replies[POST] = [json({ detail: 'Failed' }, 500)];
    await open();
    await tap();
    expect(onGaveUp).not.toHaveBeenCalled();
    await tap();
    expect(step).toMatchObject({ needed: false, busy: false, failed: false });
    expect(onGaveUp).toHaveBeenCalledTimes(1);

    // An unreadable status keeps it closed.
    replies[GET] = [json({ detail: 'Failed' }, 500)];
    await returnToFront();
    await pass(10_000);
    expect(step.needed).toBe(false);

    replies[GET] = [json(NOT_AGREED)];
    await returnToFront();
    expect(step).toMatchObject({ needed: true, failed: false });
    await tap();
    expect(step).toMatchObject({ needed: true, failed: true });
    expect(onGaveUp).toHaveBeenCalledTimes(1);
  });

  it('no answer: a failed try at ten seconds', async () => {
    replies[POST] = [never];
    await open();
    await tap();
    await pass(9_950);
    expect(step.busy).toBe(true);
    await pass(50);
    expect(step).toMatchObject({ needed: true, busy: false, failed: true });
  });

  it('a refresh that hangs: a failed try at ten seconds, and no later POST', async () => {
    const refresh = held(json({ token: 'jwt-late' }));
    replies[POST] = [json({ detail: 'expired' }, 401)];
    replies[TOKEN] = [refresh.reply];
    await open();
    await tap();
    await pass(10_000);
    expect(step).toMatchObject({ busy: false, failed: true });
    refresh.release();
    await pass(30_000);
    expect(sent(POST)).toHaveLength(1);
  });

  it('an expired JWT with a live session succeeds without an error', async () => {
    replies[POST] = [json({ detail: 'expired' }, 401), json(AGREED)];
    await open();
    await tap();
    expect(sent(POST).map((call) => call.bearer)).toEqual([JWT_FIRST, JWT_FRESH]);
    expect(step).toMatchObject({ needed: false, failed: false });
    // The refresh is not a change of account.
    expect(mounted).toEqual(['first']);
  });

  it('a dead session signs out, and nobody is told of a failure', async () => {
    replies[POST] = [json({ detail: 'Failed' }, 500), json({ detail: 'expired' }, 401)];
    await open();
    await tap();
    // The second failure would close the step and say so, were the session alive.
    replies[TOKEN] = [json({ message: 'no session' }, 401)];
    await tap();
    await pass();
    expect(mounted).toEqual(['first']);
    expect(auth.status).toBe('signedOut');
    expect(onGaveUp).not.toHaveBeenCalled();
    expect(sent(POST)).toHaveLength(2);
  });

  describe('409: the status is read once more', () => {
    beforeEach(() => {
      replies[POST] = [json({ detail: 'The terms have changed' }, 409)];
    });

    it('a version this build does not carry closes the step, with no failure', async () => {
      replies[GET] = [json(NOT_AGREED), json(OTHER_VERSION)];
      await open();
      await tap();
      expect(step).toMatchObject({ needed: false, busy: false, failed: false });
      expect(sent(GET)).toHaveLength(2);
      expect(onGaveUp).not.toHaveBeenCalled();
    });

    it.each([
      ['the version still matches', json(NOT_AGREED)],
      ['the read fails', json({ detail: 'Failed' }, 500)],
    ])('%s: a failed try, and a second closes the step', async (_l, reply) => {
      replies[GET] = [json(NOT_AGREED), reply];
      await open();
      await tap();
      expect(step).toMatchObject({ needed: true, busy: false, failed: true });
      expect(sent(GET)).toHaveLength(2);
      await tap();
      expect(step.needed).toBe(false);
      expect(onGaveUp).toHaveBeenCalledTimes(1);
    });

    it('a slow 409, then a read that never answers: over at ten seconds for both together', async () => {
      const slow = held(json({ detail: 'The terms have changed' }, 409));
      replies[POST] = [slow.reply];
      replies[GET] = [json(NOT_AGREED), never];
      await open();
      await tap();
      await pass(7_000);
      slow.release();
      await pass(2_900);
      expect(sent(GET)).toHaveLength(2);
      expect(step.busy).toBe(true);
      await pass(100);
      expect(step).toMatchObject({ needed: true, busy: false, failed: true });
    });

    it('already agreed elsewhere: done', async () => {
      replies[GET] = [json(NOT_AGREED), json(AGREED)];
      await open();
      await tap();
      expect(step).toMatchObject({ needed: false, failed: false });
    });
  });

  it('a double tap sends one request', async () => {
    await open();
    await during(() => {
      void step.agree();
      void step.agree();
    });
    expect(sent(POST)).toHaveLength(1);
  });

  it('a read in flight at the tap cannot bring the step back', async () => {
    await open();
    const stale = held(json(NOT_AGREED));
    replies[GET] = [stale.reply];
    await returnToFront();
    expect(sent(GET)).toHaveLength(2);
    await tap();
    expect(step.needed).toBe(false);
    stale.release();
    await pass();
    expect(step.needed).toBe(false);
  });

  it('returning to the front during a tap reads nothing', async () => {
    const answer = held(json(AGREED));
    replies[POST] = [answer.reply];
    await open();
    await tap();
    await returnToFront();
    expect(sent(GET)).toHaveLength(1);
    answer.release();
    await pass();
    expect(step.needed).toBe(false);
  });
});

describe('when the account changes', () => {
  const logOut = () => during(() => void auth.logout());
  const logIn = () => during(() => void auth.login('a@b.c', 'password'));

  it('log out while busy: a late success clears nothing for the next account', async () => {
    const answer = held(json(AGREED));
    replies[POST] = [answer.reply];
    await open();
    await tap();
    await logOut();
    await logIn();
    expect(mounted).toEqual(['first', 'second']);
    expect(step).toMatchObject({ needed: true, busy: false });
    answer.release();
    await pass();
    expect(step.needed).toBe(true);
    expect(sent(POST)).toHaveLength(1);
  });

  it('a late "not agreed" shows nothing for an account that has agreed', async () => {
    const answer = held(json(NOT_AGREED));
    replies[GET] = [answer.reply, json(AGREED)];
    await open();
    await logIn();
    expect(mounted).toEqual(['first', 'second']);
    answer.release();
    await pass();
    expect(step.needed).toBe(false);
  });

  it('a 401 that arrives once the next account is in place sends no second POST', async () => {
    const answer = held(json({ detail: 'expired' }, 401));
    replies[POST] = [answer.reply];
    await open();
    await tap();
    await logIn();
    expect(mounted).toEqual(['first', 'second']);
    const refreshes = sent(TOKEN).length;
    answer.release();
    await pass(30_000);
    expect(sent(POST).map((call) => call.bearer)).toEqual([JWT_FIRST]);
    expect(sent(TOKEN)).toHaveLength(refreshes);
  });

  it('a change of account during the refresh sends no second POST', async () => {
    const refresh = held(json({ token: 'jwt-late' }));
    replies[POST] = [json({ detail: 'expired' }, 401)];
    replies[TOKEN] = [refresh.reply, json({ token: 'jwt-second' })];
    await open();
    await tap();
    await logIn();
    expect(auth.session?.accessToken).toBe('jwt-second');
    refresh.release();
    await pass(30_000);
    expect(sent(POST).map((call) => call.bearer)).toEqual([JWT_FIRST]);
  });

  it('a token refresh keeps the step mounted, with its error', async () => {
    replies[POST] = [json({ detail: 'Failed' }, 500)];
    await open();
    await tap();
    await during(() => void auth.checkSession());
    expect(auth.session?.accessToken).toBe(JWT_FRESH);
    expect(mounted).toEqual(['first']);
    expect(step).toMatchObject({ needed: true, failed: true });
  });
});
