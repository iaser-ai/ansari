// @vitest-environment jsdom
import React, { useState, useSyncExternalStore } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The agreement step (#484) on the web, as the app mounts it: under the real
 * session provider and its storage, beside the real sign-in sheet. `fetch` is a
 * small server that knows each account; the router is a path and nothing else.
 */

const route = vi.hoisted(() => {
  let path = '/';
  const listeners = new Set<() => void>();
  const go = (next: string) => {
    path = next;
    for (const listener of listeners) listener();
  };
  return {
    get: () => path,
    go,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
});
vi.mock('expo-router', () => ({
  router: { push: route.go, replace: route.go },
  usePathname: () => useSyncExternalStore(route.subscribe, route.get),
}));

vi.mock('react-native-reanimated', async () => {
  const { Text, View } = await import('react-native');
  const chain = (): unknown => new Proxy({}, { get: () => () => chain() });
  const shared = (initial: number) => {
    let value = initial;
    return { get: () => value, set: (next: number) => void (value = next), value: initial };
  };
  return {
    default: { View, Text, createAnimatedComponent: (component: unknown) => component },
    Extrapolation: { CLAMP: 'clamp' },
    FadeIn: chain(),
    ReduceMotion: { System: 'system' },
    Easing: { bezier: () => () => 0 },
    cubicBezier: () => 'ease-out',
    interpolate: () => 0,
    useAnimatedStyle: (style: () => object) => style(),
    useReducedMotion: () => true,
    useSharedValue: (initial: number) => React.useRef(shared(initial)).current,
    withSpring: (to: number) => to,
    withTiming: (to: number) => to,
  };
});
vi.mock('react-native-worklets', () => ({ scheduleOnRN: (run: () => void) => run() }));
vi.mock('react-native-gesture-handler', async () => {
  const { View } = await import('react-native');
  const chain = (): unknown => new Proxy({}, { get: () => () => chain() });
  return {
    Gesture: { Pan: chain },
    GestureDetector: ({ children }: { children: React.ReactNode }) => children,
    GestureHandlerRootView: View,
  };
});
vi.mock('react-native-keyboard-controller', () => ({
  useReanimatedKeyboardAnimation: () => ({ height: { value: 0 } }),
}));
vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock('expo-secure-store', () => ({}));
vi.mock('@expo/vector-icons', () => ({ Feather: () => null }));
vi.mock('@/lib/haptics', () => ({ tapHaptic: () => {}, doneHaptic: () => {}, failedHaptic: () => {} }));
vi.mock('@/components/PressableScale', async () => {
  const { Pressable } = await import('react-native');
  return { PressableScale: Pressable };
});
vi.mock('@/components/AnsariMarkBrass', () => ({ AnsariMarkBrass: () => null }));
vi.mock('@/components/BrandMarks', () => ({ AppleMark: () => null, GoogleMark: () => null }));
vi.mock('@/lib/auth/providers/apple', () => ({ prepareAppleSignIn: () => {}, startAppleSignIn: vi.fn() }));
/** Google's button on the sheet: what it reports is called by the test. */
const google = vi.hoisted(() => ({ button: null as GoogleRenderedButtonProps | null }));
vi.mock('@/lib/auth/providers/google', () => ({
  clearGoogleAccount: async () => {},
  googleSignIn: {
    kind: 'rendered',
    Button: (props: GoogleRenderedButtonProps) => {
      google.button = props;
      return null;
    },
  },
}));
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} },
}));
const openEmail = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('@/lib/link', () => ({ openEmail }));

import { AuthSheet } from '@/components/AuthSheet';
import { TermsStepHost } from '@/components/TermsStep';
import { UnderCover } from '@/components/UnderCover';
import { TERMS } from '@/constants/legal';
import { setAccessTokenGetter } from '@/lib/api/auth-bridge';
import { mayAsk, resetAskGateForTests, takeMovedQuestion, type Question } from '@/lib/askGate';
import * as gate from '@/lib/askGate';
import { AuthProvider, useAuth } from '@/lib/auth/context';
import type { GoogleRenderedButtonProps } from '@/lib/auth/providers/types';
import { closeAuthSheet, openAuthSheet } from '@/lib/authSheet';
import { hostShareSheet, leaveShareSheet, openShareSheet, shareSheetExited } from '@/lib/shareSheet';
import { getToasts, removeToast } from '@/lib/toast';
import { setBaseUrl } from '@/vendor/api-client-react/custom-fetch';

/** The accounts that have agreed, by session token. */
let agreed = new Set<string>();
/** What the acceptance answers instead of recording, while set. */
let refuse: (() => Promise<Response>) | null = null;
/** What a route answers instead, and what its answer waits for, while set. */
let replies: Record<string, () => Promise<Response>> = {};
let held: Record<string, Promise<void>> = {};
/** Holds the status answer back, while set. */
let statusGate: Promise<void> | null = null;
let calls: string[] = [];
const count = (route_: string) => calls.filter((call) => call === route_).length;

const SIGN_UP = 'POST /api/auth/sign-up/email';
const SIGN_IN = 'POST /api/auth/sign-in/email';
const GET = 'GET /api/v2/terms/acceptance';
const POST = 'POST /api/v2/terms/acceptance';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** A token as apps/auth mints one, for an account. */
const jwtOf = (account: string) => `h.${btoa(JSON.stringify({ sub: account }))}.s`;
const accountOf = (bearer: string) =>
  bearer.startsWith('h.') ? (JSON.parse(atob(bearer.split('.')[1]!)) as { sub: string }).sub : bearer.replace('jwt-', '');

/** An account is its email's name, and its token is that name. */
async function server(url: string, init: RequestInit): Promise<Response> {
  const call = `${init.method} ${new URL(url).pathname}`;
  calls.push(call);
  const bearer = new Headers(init.headers).get('authorization')?.replace('Bearer ', '') ?? '';
  const body = init.body ? JSON.parse(init.body as string) : {};
  const account = accountOf(bearer);
  if (init.method === 'POST') await held[call];
  if (replies[call]) return replies[call]!();
  const session = (token: string) =>
    json({ token, user: { id: token } });
  switch (call) {
    case SIGN_UP:
    case 'POST /api/auth/sign-in/email': {
      const name = (body.email as string).split('@')[0]!;
      return session(name.startsWith('guest_') ? 'guest' : name);
    }
    case 'POST /api/auth/sign-in/social':
      return session(body.provider as string);
    case 'GET /api/auth/token':
      return json({ token: jwtOf(bearer) });
    case 'POST /api/auth/sign-out':
      return json({ success: true });
    case 'DELETE /api/v2/users/me':
      return json({ status: 'success' });
    case 'GET /api/v2/terms/acceptance':
      await statusGate;
      break;
    case POST:
      if (refuse) return refuse();
      agreed.add(account);
      break;
    default:
      throw new Error(`No reply for ${call}`);
  }
  const accepted = agreed.has(account);
  return json({
    current_version: TERMS.effectiveDate,
    accepted,
    accepted_at: accepted ? '2026-12-24T00:00:00.000Z' : null,
  });
}

let auth!: ReturnType<typeof useAuth>;
/** How the questions asked have ended, in order. */
let verdicts: string[] = [];
function ask(question: Question) {
  void Promise.resolve(mayAsk(question, auth)).then((verdict) => verdicts.push(verdict));
}

/** A screen with a question in it and a way to the sign-in sheet. */
function Screen() {
  auth = useAuth();
  const [question, setQuestion] = useState('');
  return (
    <>
      <input data-testid="composer" value={question} onChange={(e) => setQuestion(e.target.value)} />
      <button data-testid="rail-log-in" onClick={() => openAuthSheet('login')} />
      <button data-testid="ask" onClick={() => ask({ text: 'What is zakat?', followUp: false })} />
      <button data-testid="follow-up" onClick={() => ask({ text: 'And on gold?', followUp: true })} />
    </>
  );
}

function App() {
  return (
    <AuthProvider>
      <UnderCover>
        <Screen />
      </UnderCover>
      <TermsStepHost />
      <AuthSheet />
    </AuthProvider>
  );
}

async function during(work: () => void, ms = 60) {
  await act(async () => {
    work();
    await vi.advanceTimersByTimeAsync(ms);
  });
  for (let turn = 0; turn < 6; turn += 1) await act(() => vi.advanceTimersByTimeAsync(20));
}
const pass = (ms?: number) => during(() => {}, ms);

async function start(path = '/') {
  route.go(path);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <App />
    </QueryClientProvider>,
  );
  await pass();
}

const at = (testID: string) => screen.queryByTestId(testID);
const click = (testID: string) => during(() => void fireEvent.click(screen.getByTestId(testID)));
const link = (name: string) => screen.getByRole('link', { name });
const covered = () => at('under-cover')!.hasAttribute('inert');
const composer = () => at('composer') as HTMLInputElement;
const press = (key: string, shiftKey = false) => {
  const event = new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true });
  act(() => void document.activeElement!.dispatchEvent(event));
  return event;
};

/** The device as an earlier visit left it. */
function restore(session: { token: string; firstName?: string; lastName?: string; isGuest?: boolean }) {
  localStorage.setItem('ansari.accessToken', session.isGuest ? jwtOf(session.token) : `jwt-${session.token}`);
  localStorage.setItem('ansari.sessionToken', session.token);
  const { firstName = 'A', lastName = 'B', isGuest = false } = session;
  localStorage.setItem('ansari.userName', JSON.stringify({ firstName, lastName, isGuest }));
}
const storeGuest = () =>
  localStorage.setItem('ansari.guestCredentials', JSON.stringify({ email: 'guest_1@ansari.chat', password: 'Pass-word1!' }));

const focus = HTMLElement.prototype.focus;
const focused: Element[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  setBaseUrl('https://api.test');
  agreed = new Set();
  refuse = null;
  statusGate = null;
  replies = {};
  held = {};
  calls = [];
  verdicts = [];
  localStorage.clear();
  vi.stubGlobal('fetch', server);
  // jsdom lays nothing out, and knows nothing of `inert`: a browser takes
  // focus out of the element, and gives none to anything in it.
  const setAttribute = Element.prototype.setAttribute;
  vi.spyOn(Element.prototype, 'setAttribute').mockImplementation(function (this: Element, name, value) {
    setAttribute.call(this, name, value);
    if (name === 'inert' && this.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
  });
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(10);
  focused.length = 0;
  vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement) {
    if (this.closest('[inert]')) return;
    focused.push(this);
    focus.call(this);
  });
});

afterEach(() => {
  act(() => closeAuthSheet());
  cleanup();
  resetAskGateForTests();
  for (const { id } of getToasts()) removeToast(id);
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  setBaseUrl(null);
});

describe('who is asked', () => {
  const EMAIL = { email: 'amina@x.org', password: 'password' };
  const token = { token: 'id-token', nonce: 'n' };
  const arrivals: [string, string, () => Promise<void>][] = [
    ['email sign-up', 'amina', () => auth.register(EMAIL)],
    ['email sign-in', 'amina', () => auth.login(EMAIL.email, EMAIL.password)],
    ['Google', 'google', () => auth.submitProviderToken('google', token)],
    ['Apple', 'apple', () => auth.submitProviderToken('apple', token)],
  ];

  it.each(arrivals)('%s: asked when it has not agreed, not when it has', async (_label, name, arrive) => {
    agreed.add('guest');
    await start();
    expect(at('terms-card')).toBeNull();
    await during(() => void arrive());
    expect(auth.session?.sessionToken).toBe(name);
    expect(at('terms-card')).not.toBeNull();
    expect(at('terms-log-out')).not.toBeNull();
    expect(at('terms-delete-account')).not.toBeNull();

    await during(() => void auth.logout());
    agreed.add(name);
    await during(() => void arrive());
    expect(auth.session?.sessionToken).toBe(name);
    expect(at('terms-card')).toBeNull();
  });

  const guests: [string, () => void][] = [
    ['a restored guest', () => restore({ token: 'guest', firstName: 'Welcome', lastName: 'Guest', isGuest: true })],
    ['a stored guest signed back into', storeGuest],
  ];
  it('a visitor: nobody to ask, so no card and no request', async () => {
    await start();
    expect(auth.status).toBe('signedOut');
    expect(at('terms-card')).toBeNull();
    expect(covered()).toBe(false);
    expect(calls).toEqual([]);
  });

  it('a restored account: asked when it has not agreed, not when it has', async () => {
    restore({ token: 'amina' });
    await start();
    expect(auth.session?.sessionToken).toBe('amina');
    expect(at('terms-log-out')).not.toBeNull();
    expect(at('terms-delete-account')).not.toBeNull();
    expect(at('terms-not-now')).toBeNull();
    cleanup();

    agreed.add('amina');
    await start();
    expect(auth.session?.sessionToken).toBe('amina');
    expect(at('terms-card')).toBeNull();
    expect(covered()).toBe(false);
  });

  it.each(guests)('%s: not at launch; when it asks, unless it has agreed', async (_label, prepare) => {
    prepare();
    await start();
    expect(auth.session?.sessionToken).toBe('guest');
    expect(at('terms-card')).toBeNull();
    expect(covered()).toBe(false);
    await click('ask');
    expect(at('terms-log-in')).not.toBeNull();
    expect(at('terms-not-now')).not.toBeNull();
    expect(at('terms-delete-account')).toBeNull();
    expect(verdicts).toEqual([]);
    await click('terms-agree');
    expect(at('terms-card')).toBeNull();
    expect(verdicts).toEqual(['send']);
    expect(agreed).toEqual(new Set(['guest']));
    act(() => cleanup());

    localStorage.clear();
    prepare();
    await start();
    await click('ask');
    expect(at('terms-card')).toBeNull();
    expect(verdicts).toEqual(['send', 'send']);
    expect(count(SIGN_UP)).toBe(0);
  });

  it('an account named "Welcome Guest" counts as a guest: asked when it asks', async () => {
    restore({ token: 'amina', firstName: 'Welcome', lastName: 'Guest' });
    localStorage.setItem('ansari.accessToken', jwtOf('amina'));
    await start();
    expect(auth.isGuest).toBe(true);
    expect(at('terms-card')).toBeNull();
    await click('ask');
    await click('terms-agree');
    expect(at('terms-card')).toBeNull();
    expect(agreed).toEqual(new Set(['amina']));
    expect(verdicts).toEqual(['send']);
  });

  it.each(['/share/abc', '/reset-password'])('%s: no card and no guest made', async (path) => {
    await start(path);
    expect(at('terms-card')).toBeNull();
    expect(calls).toEqual([]);
  });

  it('a public page shows no card to an account that has not agreed; the next screen does', async () => {
    restore({ token: 'amina' });
    await start('/share/abc');
    expect(at('terms-card')).toBeNull();
    await during(() => route.go('/'));
    expect(at('terms-card')).not.toBeNull();
  });
});

describe('the card', () => {
  beforeEach(() => restore({ token: 'amina' }));

  it('has its parts in order, with the approved words', async () => {
    await start();
    expect(at('terms-card')!.textContent).toBe(
      'One quick thing' +
        'By tapping "I agree", you confirm you are 18 or older and that you have read and agree to the Ansari Terms of Service and Privacy Policy.' +
        'I agree' +
        'Log out' +
        'Questions? Email feedback@askansari.ai' +
        'Delete account',
    );
  });

  it('on a wide window the footer is one line, parted by a dot', async () => {
    const width = vi.spyOn(document.documentElement, 'clientWidth', 'get');
    const resize = (to: number) => {
      width.mockReturnValue(to);
      act(() => void window.dispatchEvent(new Event('resize')));
    };
    resize(1200);
    await start();
    expect(at('terms-footer')!.textContent).toBe('Questions? Email feedback@askansari.ai·Delete account');
    resize(0);
  });

  it.each([
    ['Terms of Service', '/terms'],
    ['Privacy Policy', '/privacy'],
    ['Delete account', '/delete-account'],
  ])('%s opens uncovered, without agreeing, and the card is back on the next screen', async (name, path) => {
    await start();
    await during(() => void fireEvent.click(link(name)));
    expect(route.get()).toBe(path);
    expect(at('terms-card')).toBeNull();
    expect(covered()).toBe(false);
    await during(() => route.go('/'));
    expect(at('terms-card')).not.toBeNull();
    expect(covered()).toBe(true);
    expect(count(POST)).toBe(0);
  });

  it('the address opens an email', async () => {
    await start();
    fireEvent.click(link('Email feedback@askansari.ai'));
    expect(openEmail).toHaveBeenCalledWith('feedback@askansari.ai');
  });

  it('a first failure says so on the card; a second closes it with a notice', async () => {
    refuse = async () => json({ detail: 'Failed' }, 500);
    await start();
    await click('terms-agree');
    expect(at('terms-error')!.textContent).toBe('We could not record your agreement. Please try again.');
    expect(getToasts()).toEqual([]);
    await click('terms-agree');
    expect(at('terms-card')).toBeNull();
    expect(covered()).toBe(false);
    expect(getToasts().map(({ kind, message }) => [kind, message])).toEqual([
      ['error', 'We could not record your agreement. We will ask you again later.'],
    ]);
  });

  it('while "I agree" waits: busy, one request, and log out still works', async () => {
    refuse = () => new Promise(() => {});
    await start('/chat/1');
    await click('terms-agree');
    await click('terms-agree');
    expect(count(POST)).toBe(1);
    expect(at('terms-agree')!.getAttribute('aria-busy')).toBe('true');
    await click('terms-log-out');
    expect(route.get()).toBe('/');
    expect(auth.status).toBe('signedOut');
    expect(at('terms-card')).toBeNull();
    expect(covered()).toBe(false);
  });

  it('logging out without agreeing records nothing, and signing in again asks again', async () => {
    await start();
    await click('terms-log-out');
    expect(auth.status).toBe('signedOut');
    await during(() => void auth.login('amina@x.org', 'password'));
    expect(at('terms-log-out')).not.toBeNull();
    expect(count(POST)).toBe(0);
  });

  it('a completed deletion leaves the app signed out, with no card and no guest made', async () => {
    await start();
    await click('terms-delete-account');
    await during(() => void auth.deleteAccount());
    await during(() => route.go('/'));
    expect(auth.status).toBe('signedOut');
    expect(at('terms-card')).toBeNull();
    expect(count(SIGN_UP)).toBe(0);
  });
});

describe('the app behind it', () => {
  it('a typed question and its focus survive the card', async () => {
    restore({ token: 'amina' });
    let open!: () => void;
    statusGate = new Promise((resolve) => (open = resolve));
    await start();
    const field = composer();
    act(() => field.focus());
    fireEvent.change(field, { target: { value: 'What is zakat?' } });
    expect(covered()).toBe(false);

    open();
    await pass();
    expect(covered()).toBe(true);
    expect(at('terms-card')!.contains(document.activeElement)).toBe(true);

    await click('terms-agree');
    expect(covered()).toBe(false);
    expect(composer()).toBe(field);
    expect(field.value).toBe('What is zakat?');
    expect(document.activeElement).toBe(field);
  });

  it('Escape and a press on the cover do nothing; Tab goes round inside the card', async () => {
    restore({ token: 'amina' });
    await start();
    expect(press('Escape').defaultPrevented).toBe(true);
    await during(() => void fireEvent.click(at('terms-cover')!));
    expect(at('terms-card')).not.toBeNull();

    const first = link('Terms of Service');
    const last = at('terms-delete-account')!;
    // The card itself, named by its heading: no link is singled out on arrival.
    const card = at('terms-card')!;
    expect(document.activeElement).toBe(card);
    expect(card.getAttribute('role')).toBe('dialog');
    expect(document.getElementById(card.getAttribute('aria-labelledby')!)!.textContent).toBe('One quick thing');
    press('Tab', true);
    expect(document.activeElement).toBe(last);
    press('Tab');
    expect(document.activeElement).toBe(first);
  });

  it('a system panel waiting behind the share sheet does not open over the card', async () => {
    const target = { kind: 'answer' as const, text: 'Alms.', threadId: 't1' };
    const unhost = hostShareSheet('t1');
    const panel = vi.fn();
    const leave = () => {
      openShareSheet(target);
      leaveShareSheet(panel);
    };
    await start();
    leave();
    shareSheetExited();
    expect(panel).toHaveBeenCalledTimes(1);

    leave();
    await click('ask');
    expect(at('terms-card')).not.toBeNull();
    shareSheetExited();
    expect(panel).toHaveBeenCalledTimes(1);
    unhost();
  });
});

describe('a visitor who asks', () => {
  const TOKEN = 'GET /api/auth/token';
  const SHOWN = ['terms-agree', 'terms-log-in', 'terms-not-now'];
  const saysDisabled = (testID: string) => at(testID)!.getAttribute('aria-disabled') === 'true';
  const guestsSaved = () => localStorage.getItem('ansari.guestCredentials');

  it('the card; "I agree" makes one guest, records, and lets the question go, in that order', async () => {
    await start();
    await click('ask');
    expect(calls).toEqual([]);
    expect(at('terms-card')!.textContent).toBe(
      'One quick thing' +
        'By tapping "I agree", you confirm you are 18 or older and that you have read and agree to the Ansari Terms of Service and Privacy Policy.' +
        'I agree' +
        'Log in' +
        'Not now' +
        'Questions? Email feedback@askansari.ai',
    );
    expect(covered()).toBe(true);
    await click('terms-agree');
    // The status is the acceptance's own answer: it is not read again.
    expect(calls).toEqual([SIGN_UP, TOKEN, POST]);
    expect(agreed).toEqual(new Set(['guest']));
    expect(verdicts).toEqual(['send']);
    expect(at('terms-card')).toBeNull();
    expect(covered()).toBe(false);
    await click('ask');
    expect(verdicts).toEqual(['send', 'send']);
    expect(count(GET)).toBe(0);
  });

  it.each([
    ['"Not now"', () => click('terms-not-now')],
    ['Escape', () => during(() => void press('Escape'))],
  ])('%s: the question is kept, and nothing is made', async (_label, leave) => {
    await start();
    act(() => composer().focus());
    await click('ask');
    await leave();
    expect(at('terms-card')).toBeNull();
    expect(covered()).toBe(false);
    expect(verdicts).toEqual(['keep']);
    expect(calls).toEqual([]);
    expect(document.activeElement).toBe(composer());
  });

  it('while "I agree" is answered: one card, and nothing on it responds', async () => {
    let answer!: () => void;
    held[POST] = new Promise((resolve) => (answer = resolve));
    await start();
    await click('ask');
    act(() => at('terms-agree')!.focus());
    await click('terms-agree');
    // The guest is in place, and its own step does not come up beside this one.
    expect(auth.isGuest).toBe(true);
    expect(screen.getAllByTestId('terms-card')).toHaveLength(1);
    expect(count(GET)).toBe(0);
    for (const testID of SHOWN) expect(saysDisabled(testID)).toBe(true);
    expect(document.activeElement).toBe(at('terms-agree'));

    for (const testID of SHOWN) await click(testID);
    await during(() => void fireEvent.click(link('Terms of Service')));
    await during(() => void press('Escape'));
    await click('rail-log-in');
    expect(route.get()).toBe('/');
    expect(at('email-input')).toBeNull();
    expect(count(POST)).toBe(1);
    expect(verdicts).toEqual([]);

    answer();
    await pass();
    expect(verdicts).toEqual(['send']);
    await click('rail-log-in');
    expect(at('email-input')).not.toBeNull();
  });

  it.each([
    ['5xx', async () => json({ message: 'down' }, 503)],
    ['offline', () => Promise.reject(new TypeError('Failed to fetch'))],
  ])('the guest cannot be made (%s): says so, keeps the question, and can be tried again', async (_label, reply) => {
    replies[SIGN_UP] = reply;
    replies[SIGN_IN] = async () => json({ message: 'Invalid email or password' }, 401);
    await start();
    await click('ask');
    await click('terms-agree');
    expect(at('terms-error')!.textContent).toBe("Couldn't reach Ansari. Check your connection and try again.");
    for (const testID of SHOWN) expect(saysDisabled(testID)).toBe(false);
    expect(verdicts).toEqual([]);
    expect(count(SIGN_UP)).toBe(1);

    replies = { [SIGN_IN]: replies[SIGN_IN]! };
    await click('terms-agree');
    expect(verdicts).toEqual(['send']);
    expect(agreed).toEqual(new Set(['guest']));
  });

  it('no answer: the try ends at ten seconds', async () => {
    held[SIGN_UP] = new Promise(() => {});
    await start();
    await click('ask');
    await click('terms-agree');
    await pass(9_000);
    expect(at('terms-agree')!.getAttribute('aria-busy')).toBe('true');
    await pass(1_000);
    expect(at('terms-error')!.textContent).toBe("Couldn't reach Ansari. Check your connection and try again.");
    expect(verdicts).toEqual([]);
  });

  it('a slow guest and a slow recording: ten seconds for both together', async () => {
    held[SIGN_UP] = new Promise((resolve) => setTimeout(resolve, 6_000));
    held[POST] = new Promise(() => {});
    await start();
    await click('ask');
    await click('terms-agree');
    await pass(6_000);
    expect(count(POST)).toBe(1);
    await pass(4_000);
    expect(at('terms-error')!.textContent).toBe('We could not record your agreement. Please try again.');
    expect(auth.isGuest).toBe(true);

    // The recording failed, not the guest: the retry records for the same one.
    held = {};
    const before = calls.length;
    await click('terms-agree');
    expect(calls.slice(before)).toEqual([POST]);
    expect(count(SIGN_UP)).toBe(1);
    expect(agreed).toEqual(new Set(['guest']));
    expect(verdicts).toEqual(['send']);
  });

  const limit = (header?: string) => async () =>
    new Response('{"message":"busy"}', {
      status: 429,
      headers: { 'content-type': 'application/json', ...(header === undefined ? {} : { 'X-Retry-After': header }) },
    });
  it.each([
    ['gives no time', undefined, 60],
    ['gives a shorter one', '20', 20],
    ['gives a longer one', '600', 60],
    ['cannot be read', 'soon', 60],
  ])('a limit whose answer %s: says so, and "I agree" waits, also after "Not now"', async (_label, header, seconds) => {
    replies[SIGN_UP] = limit(header);
    replies[SIGN_IN] = async () => json({ message: 'Invalid email or password' }, 401);
    await start();
    await click('ask');
    await click('terms-agree');
    const TOO_MANY = 'Too many attempts. Please wait a minute and try again.';
    expect(at('terms-error')!.textContent).toBe(TOO_MANY);
    expect(saysDisabled('terms-agree')).toBe(true);
    expect(saysDisabled('terms-log-in')).toBe(false);

    await click('terms-not-now');
    await click('ask');
    expect(at('terms-error')!.textContent).toBe(TOO_MANY);
    replies = { [SIGN_IN]: replies[SIGN_IN]! };
    await pass((seconds - 3) * 1_000);
    await click('terms-agree');
    expect(count(SIGN_UP)).toBe(1);
    await pass(3_000);
    expect(saysDisabled('terms-agree')).toBe(false);
    await click('terms-agree');
    expect(verdicts).toEqual(['keep', 'send']);
    expect(count(SIGN_UP)).toBe(2);
  });

  it('credentials that cannot be saved: the storage message, no session, and a retry makes no second account', async () => {
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError: the platform’s own text');
    });
    await start();
    await click('ask');
    await click('terms-agree');
    expect(at('terms-error')!.textContent).toBe('Local storage is unavailable; the session cannot be saved.');
    expect(auth.status).toBe('signedOut');
    expect(verdicts).toEqual([]);
    full.mockRestore();
    await click('terms-agree');
    expect(count(SIGN_UP)).toBe(1);
    expect(guestsSaved()).not.toBeNull();
    expect(verdicts).toEqual(['send']);
  });

  it('a recording that fails: tried again for the same guest; after a second the question goes, and the next asks again', async () => {
    refuse = async () => json({ detail: 'Failed' }, 500);
    // Nor can the status be read: the next question is asked all the same.
    replies[GET] = async () => json({ detail: 'Failed' }, 404);
    await start();
    await click('ask');
    await click('terms-agree');
    expect(at('terms-error')!.textContent).toBe('We could not record your agreement. Please try again.');
    expect(verdicts).toEqual([]);
    await click('terms-agree');
    expect(verdicts).toEqual(['send']);
    expect(at('terms-card')).toBeNull();
    expect(getToasts().map(({ message }) => message)).toEqual([
      'We could not record your agreement. We will ask you again later.',
    ]);

    // The guest's own card now, twice over: each question asks again.
    for (const sent of [2, 3]) {
      await click('ask');
      expect(at('terms-error')).toBeNull();
      await click('terms-agree');
      expect(at('terms-error')).not.toBeNull();
      await click('terms-agree');
      expect(verdicts).toHaveLength(sent);
    }
    refuse = null;
    await click('ask');
    await click('terms-agree');
    expect(agreed).toEqual(new Set(['guest']));
    expect(count(SIGN_UP)).toBe(1);
    expect(verdicts).toEqual(['send', 'send', 'send', 'send']);
  });

  it('one failed recording, then "Not now": the next card starts with no failure', async () => {
    refuse = async () => json({ detail: 'Failed' }, 500);
    await start();
    await click('ask');
    await click('terms-agree');
    await click('terms-not-now');
    for (let round = 0; round < 2; round += 1) {
      await click('ask');
      expect(at('terms-error')).toBeNull();
      await click('terms-agree');
      expect(at('terms-error')).not.toBeNull();
      await click('terms-not-now');
    }
    expect(verdicts).toEqual(['keep', 'keep', 'keep']);
  });

  it("the server's version is not this build's: the guest is made, nothing is recorded, and the question goes", async () => {
    const other = { current_version: '2027-01-01', accepted: false, accepted_at: null };
    refuse = async () => json({ detail: 'The terms have changed' }, 409);
    replies[GET] = async () => json(other);
    await start();
    await click('ask');
    await click('terms-agree');
    expect(verdicts).toEqual(['send']);
    expect(agreed.size).toBe(0);
    expect(auth.isGuest).toBe(true);
    await click('ask');
    expect(verdicts).toEqual(['send', 'send']);
  });

  it('the terms can be read from the card, and it is there again, with the question', async () => {
    await start();
    await click('ask');
    await during(() => void fireEvent.click(link('Privacy Policy')));
    expect(route.get()).toBe('/privacy');
    expect(at('terms-card')).toBeNull();
    expect(covered()).toBe(false);
    await during(() => route.go('/'));
    expect(at('terms-card')).not.toBeNull();
    await click('terms-agree');
    expect(verdicts).toEqual(['send']);
  });

  it('a sign-in from the rail while reading the terms: the question is not sent', async () => {
    agreed.add('amina');
    await start();
    await click('ask');
    await during(() => void fireEvent.click(link('Terms of Service')));
    await click('rail-log-in');
    await during(() => void auth.login('amina@x.org', 'password'));
    await during(() => route.go('/'));
    expect(verdicts).toEqual(['keep']);
    expect(at('terms-card')).toBeNull();
  });

  it('a log-in that lands while the guest is being made: nothing recorded, nothing sent', async () => {
    let answer!: () => void;
    held[SIGN_UP] = new Promise((resolve) => (answer = resolve));
    agreed.add('amina');
    await start();
    await click('ask');
    await click('terms-agree');
    await during(() => void auth.login('amina@x.org', 'password'));
    answer();
    await pass();
    expect(auth.session?.sessionToken).toBe('amina');
    expect(count(POST)).toBe(0);
    expect(verdicts).toEqual(['keep']);
    // The sheet is free again, and the guest's credentials are kept.
    await click('rail-log-in');
    expect(at('email-input')).not.toBeNull();
    expect(guestsSaved()).not.toBeNull();
  });

  it('an account that lands during the recording: the question is not sent from it', async () => {
    let answer!: () => void;
    held[POST] = new Promise((resolve) => (answer = resolve));
    agreed.add('amina');
    await start();
    await click('ask');
    await click('terms-agree');
    await during(() => void auth.login('amina@x.org', 'password'));
    answer();
    await pass();
    expect(verdicts).toEqual(['keep']);
    expect(at('terms-card')).toBeNull();
  });

  it('a log-out with a question waiting for a status: not sent, while the sign-out is still in the air', async () => {
    restore({ token: 'guest', isGuest: true });
    statusGate = new Promise(() => {});
    held['POST /api/auth/sign-out'] = new Promise(() => {});
    await start();
    await click('ask');
    await during(() => void auth.logout());
    await pass(5_000);
    expect(verdicts).toEqual(['keep']);
  });

  it('a status whose read failed is read again for the question', async () => {
    restore({ token: 'guest', isGuest: true });
    replies[GET] = async () => json({ detail: 'Not Found' }, 404);
    await start();
    expect(count(GET)).toBe(1);
    // Still unreadable: the question does not wait the time out.
    await click('ask');
    expect(count(GET)).toBe(2);
    expect(verdicts).toEqual(['send']);
    replies = {};
    await click('ask');
    expect(verdicts).toEqual(['send']);
    expect(at('terms-card')).not.toBeNull();
  });
});

describe('an agreement is recorded for the account whose card was pressed (#535)', () => {
  /** Somebody else is held from this moment, and nothing has been drawn since. */
  const nowHeld = (account: string) => setAccessTokenGetter(() => jwtOf(account));
  /** The terms have changed on the server, and the account here by the time it says so. */
  const changedMeanwhile = () => {
    refuse = async () => {
      nowHeld('bilal');
      return json({ detail: 'version' }, 409);
    };
  };

  it("an account's card, with another held before the request goes: nothing is recorded", async () => {
    restore({ token: 'amina' });
    await start();
    expect(at('terms-card')).not.toBeNull();
    await during(() => {
      fireEvent.click(screen.getByTestId('terms-agree'));
      expect(count(POST)).toBe(0);
      nowHeld('bilal');
    });
    expect(count(POST)).toBe(0);
    expect(agreed).toEqual(new Set());
  });

  it("an account's card, with another held after the first request: no status is read as theirs", async () => {
    restore({ token: 'amina' });
    await start();
    changedMeanwhile();
    const before = count(GET);
    await click('terms-agree');
    expect(count(POST)).toBe(1);
    expect(count(GET)).toBe(before);
  });

  it("a visitor's card, with another held after the first request: the same", async () => {
    await start();
    await click('ask');
    changedMeanwhile();
    await click('terms-agree');
    expect(count(POST)).toBe(1);
    expect(count(GET)).toBe(0);
    expect(agreed).toEqual(new Set());
  });

  it("a visitor's card: the guest just made is whose agreement it is, with another held before it goes", async () => {
    await start();
    await click('ask');
    // The guest is held for the gate's own look at it, and somebody else after that.
    const { actAs } = gate;
    vi.spyOn(gate, 'actAs').mockImplementation((...args) => {
      const kept = actAs(...args);
      nowHeld('bilal');
      return kept;
    });
    await click('terms-agree');
    expect(gate.actAs).toHaveBeenCalledTimes(1);
    expect(count(POST)).toBe(0);
    expect(agreed).toEqual(new Set());
  });
});

describe('two tabs over one storage', () => {
  it('a visitor who agreed in the other tab: one guest, no second card', async () => {
    await start();
    // The other tab, agreed, as this one's storage then holds it.
    storeGuest();
    restore({ token: 'guest', isGuest: true });
    agreed.add('guest');
    await click('ask');
    expect(auth.session?.sessionToken).toBe('guest');
    expect(at('terms-card')).toBeNull();
    expect(verdicts).toEqual(['send']);
    expect(count(SIGN_UP) + count(SIGN_IN)).toBe(0);
  });

  it('a real account signed in there that has not agreed: its own card first, and the question after it', async () => {
    await start();
    restore({ token: 'amina' });
    localStorage.setItem('ansari.accessToken', jwtOf('amina'));
    await click('ask');
    expect(auth.session?.sessionToken).toBe('amina');
    expect(at('terms-log-out')).not.toBeNull();
    expect(at('terms-not-now')).toBeNull();
    // An account's card has no way past it, so the question still waits.
    press('Escape');
    await pass();
    expect(at('terms-card')).not.toBeNull();
    expect(verdicts).toEqual([]);
    await click('terms-agree');
    expect(agreed).toEqual(new Set(['amina']));
    expect(verdicts).toEqual(['send']);
  });

  /** What the other tab stores, and what this one's storage must still hold afterwards. */
  const signInThere = () => {
    restore({ token: 'amina' });
    localStorage.setItem('ansari.accessToken', jwtOf('amina'));
    return stored();
  };
  const stored = () => ['accessToken', 'sessionToken', 'userName'].map((key) => localStorage.getItem(`ansari.${key}`));

  it('signed in there once the card is up, and it has not agreed: "I agree" makes no guest and is not its agreement', async () => {
    await start();
    await click('ask');
    expect(at('terms-not-now')).not.toBeNull();
    const theirs = signInThere();
    await click('terms-agree');
    expect(count(SIGN_UP) + count(SIGN_IN) + count(POST)).toBe(0);
    expect(stored()).toEqual(theirs);
    expect(agreed).toEqual(new Set());
    expect(verdicts).toEqual([]);
    // Its own card, which it can answer, and the sheet can open again.
    expect(at('terms-log-out')).not.toBeNull();
    await click('terms-agree');
    expect(agreed).toEqual(new Set(['amina']));
    expect(verdicts).toEqual(['send']);
    await click('rail-log-in');
    expect(at('email-input')).not.toBeNull();
  });

  it('that holds by itself, not because the visitor\u2019s card is gone and its request aborted', async () => {
    await start();
    await click('ask');
    signInThere();
    vi.spyOn(AbortController.prototype, 'abort').mockImplementation(() => {});
    await click('terms-agree');
    expect(at('terms-log-out')).not.toBeNull();
    expect(count(POST)).toBe(0);
  });

  it('signed in there once the card is up, and it has agreed: the question goes from it', async () => {
    agreed.add('amina');
    await start();
    await click('ask');
    const theirs = signInThere();
    await click('terms-agree');
    expect(count(SIGN_UP) + count(SIGN_IN) + count(POST)).toBe(0);
    expect(stored()).toEqual(theirs);
    expect(auth.session?.sessionToken).toBe('amina');
    expect(at('terms-card')).toBeNull();
    expect(verdicts).toEqual(['send']);
  });

  it('a follow-up then goes home, unsent', async () => {
    agreed.add('amina');
    await start('/chat/1');
    await click('follow-up');
    signInThere();
    await click('terms-agree');
    expect(route.get()).toBe('/');
    expect(verdicts).toEqual(['keep']);
    expect(takeMovedQuestion()).toBe('And on gold?');
  });

  it('signed in there while the guest is being made: the guest is dropped, nothing recorded, nothing sent', async () => {
    let answer!: () => void;
    held[SIGN_UP] = new Promise((resolve) => (answer = resolve));
    await start();
    await click('ask');
    await click('terms-agree');
    expect(count(SIGN_UP)).toBe(1);
    const theirs = signInThere();
    answer();
    await pass();
    expect(stored()).toEqual(theirs);
    expect(auth.session?.sessionToken).toBe('amina');
    expect(count(POST)).toBe(0);
    expect(verdicts).toEqual(['keep']);
    // The account is then asked for itself.
    expect(at('terms-log-out')).not.toBeNull();
  });

  it.each([
    ['somebody else', 'amina', 'failed'],
    ['the same guest', 'guest', 'resumed'],
  ])('signed in there while the stored guest is resumed, as %s: that session is used, not written over', async (_l, token, ends) => {
    let answer!: () => void;
    held[SIGN_IN] = new Promise((resolve) => (answer = resolve));
    storeGuest();
    await start();
    let ended = '';
    void auth.resumeGuest().then((how) => (ended = how));
    restore({ token, isGuest: token === 'guest' });
    localStorage.setItem('ansari.accessToken', jwtOf(token));
    localStorage.setItem('ansari.sessionToken', `${token}-there`);
    const theirs = stored();
    answer();
    await pass();
    expect(stored()).toEqual(theirs);
    expect(auth.session?.sessionToken).toBe(`${token}-there`);
    expect(ended).toBe(ends);
  });
});

describe('with the sign-in sheet', () => {
  // A device whose guest is signed back in to, except where it says otherwise.
  beforeEach(storeGuest);

  it('opens above a guest’s card, and closing it returns to "Log in"', async () => {
    await start();
    await click('ask');
    act(() => at('terms-log-in')!.focus());
    await click('terms-log-in');
    expect(at('email-input')).not.toBeNull();
    expect(at('terms-card')!.contains(document.activeElement)).toBe(false);

    focused.length = 0;
    await pass(5_000);
    expect(focused.filter((node) => at('terms-card')!.contains(node))).toEqual([]);

    // Escape belongs to the sheet while it is up.
    press('Escape');
    await pass(1_000);
    expect(at('email-input')).toBeNull();
    expect(at('terms-card')).not.toBeNull();
    expect(document.activeElement).toBe(at('terms-log-in'));
  });

  it('a card that arrives under the open sheet takes focus only once it closes', async () => {
    restore({ token: 'amina' });
    let open!: () => void;
    statusGate = new Promise((resolve) => (open = resolve));
    await start();
    act(() => at('rail-log-in')!.focus());
    await click('rail-log-in');
    const email = at('email-input')!;
    act(() => email.focus());

    focused.length = 0;
    open();
    await pass(5_000);
    expect(at('terms-card')).not.toBeNull();
    expect(at('email-input')).toBe(email);
    expect(document.activeElement).toBe(email);
    expect(focused).toEqual([]);

    await during(() => closeAuthSheet(), 1_000);
    expect(at('terms-card')!.contains(document.activeElement)).toBe(true);
  });

  it('focus dropped by a sheet on its way out is taken back into the card', async () => {
    restore({ token: 'amina' });
    await start();
    act(() => (document.activeElement as HTMLElement).blur());
    expect(document.activeElement).toBe(document.body);
    await pass(1_000);
    expect(at('terms-card')!.contains(document.activeElement)).toBe(true);
  });

  it('a failed try on the guest’s card is not carried to the account signed in to', async () => {
    await start();
    await click('ask');
    refuse = async () => json({ detail: 'Failed' }, 500);
    await click('terms-agree');
    expect(at('terms-error')).not.toBeNull();
    await during(() => void auth.login('amina@x.org', 'password'));
    expect(at('terms-log-out')).not.toBeNull();
    expect(at('terms-error')).toBeNull();
  });

  const logIn = async () => {
    await click('terms-log-in');
    fireEvent.change(at('email-input')!, { target: { value: 'amina@x.org' } });
    fireEvent.change(at('password-input')!, { target: { value: 'password' } });
    await click('auth-submit');
    await pass(1_000);
    expect(auth.session?.sessionToken).toBe('amina');
  };

  it.each([
    ['a guest', storeGuest],
    ['a visitor', () => localStorage.clear()],
  ])('%s logs in from it to an account that has agreed: no card, no guest, and the question goes', async (_l, prepare) => {
    prepare();
    agreed.add('amina');
    await start();
    await click('ask');
    await logIn();
    expect(at('terms-card')).toBeNull();
    expect(covered()).toBe(false);
    expect(verdicts).toEqual(['send']);
    expect(count(SIGN_UP)).toBe(0);
    expect(count(POST)).toBe(0);
  });

  it('to one that has not: its own card, once, and the question after it', async () => {
    localStorage.clear();
    await start();
    await click('ask');
    await logIn();
    expect(at('terms-log-out')).not.toBeNull();
    expect(verdicts).toEqual([]);
    await click('terms-agree');
    expect(verdicts).toEqual(['send']);
    expect(agreed).toEqual(new Set(['amina']));
  });

  it('a follow-up: the app goes home, and the question is not sent', async () => {
    agreed.add('amina');
    await start('/chat/1');
    await click('follow-up');
    await logIn();
    expect(route.get()).toBe('/');
    expect(verdicts).toEqual(['keep']);
    expect(takeMovedQuestion()).toBe('And on gold?');
  });

  it('under the open sheet the card cannot be agreed to, by a press or a key', async () => {
    localStorage.clear();
    await start();
    await click('ask');
    await click('terms-log-in');
    await click('terms-agree');
    await click('terms-not-now');
    expect(calls).toEqual([]);
    expect(verdicts).toEqual([]);
    // Escape is the sheet's, and leaves the card up.
    press('Escape');
    await pass(1_000);
    expect(at('email-input')).toBeNull();
    expect(at('terms-card')).not.toBeNull();
    expect(verdicts).toEqual([]);
  });

  it('an account’s own "I agree" too: not under the sheet, and the sheet not during it', async () => {
    restore({ token: 'amina' });
    let answer!: () => void;
    held[POST] = new Promise((resolve) => (answer = resolve));
    await start();
    await click('rail-log-in');
    await click('terms-agree');
    expect(count(POST)).toBe(0);
    await during(() => closeAuthSheet(), 1_000);
    await click('terms-agree');
    await click('rail-log-in');
    expect(at('email-input')).toBeNull();
    answer();
    await pass();
    await click('rail-log-in');
    expect(at('email-input')).not.toBeNull();
  });
});

/** #532's lock is the sheet's, and the question waits on the card beneath it. */
describe('with a provider’s window open from the card’s "Log in"', () => {
  const SOCIAL = 'POST /api/auth/sign-in/social';
  const credential = { token: 'google.token', nonce: 'n' };
  const locked = () => at('auth-submit')!.getAttribute('aria-disabled') === 'true';

  beforeEach(async () => {
    vi.stubEnv('EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID', 'web.apps.googleusercontent.com');
    await start();
    await click('ask');
    await click('terms-log-in');
    await during(() => google.button!.onAttemptStart());
    expect(locked()).toBe(true);
  });

  it('it ends in an account: the sheet goes, and the question goes from that account', async () => {
    agreed.add('google');
    await pass(30_000);
    expect(verdicts).toEqual([]);
    await during(() => google.button!.onCredential(credential), 1_000);
    expect(at('email-input')).toBeNull();
    expect(at('terms-card')).toBeNull();
    expect(auth.session?.sessionToken).toBe('google');
    expect(verdicts).toEqual(['send']);
    expect(count(SIGN_UP)).toBe(0);
  });

  it('they come back without one: the sheet is free, the question still waits, and email then sends it', async () => {
    agreed.add('amina');
    await during(() => google.button!.onAttemptEnd('returned'));
    expect(locked()).toBe(false);
    expect(at('terms-card')).not.toBeNull();
    expect(verdicts).toEqual([]);
    fireEvent.change(at('email-input')!, { target: { value: 'amina@x.org' } });
    fireEvent.change(at('password-input')!, { target: { value: 'password' } });
    await click('auth-submit');
    await pass(1_000);
    expect(verdicts).toEqual(['send']);
  });

  it('they close the sheet: the card answers again, and that window can no longer sign anyone in', async () => {
    const old = google.button!;
    press('Escape');
    await pass(1_000);
    expect(at('email-input')).toBeNull();
    await during(() => old.onCredential(credential));
    expect(count(SOCIAL)).toBe(0);
    await click('terms-agree');
    expect(auth.isGuest).toBe(true);
    expect(verdicts).toEqual(['send']);
  });

  it('they close it while the credential is being posted: signed in, and the question is kept, not sent', async () => {
    let answer!: () => void;
    held[SOCIAL] = new Promise((resolve) => (answer = resolve));
    await during(() => google.button!.onCredential(credential));
    press('Escape');
    await pass(1_000);
    expect(at('terms-not-now')).not.toBeNull();
    answer();
    await pass();
    expect(auth.session?.sessionToken).toBe('google');
    expect(verdicts).toEqual(['keep']);
    // Its own card, which is an account's.
    expect(at('terms-log-out')).not.toBeNull();
    expect(at('terms-not-now')).toBeNull();
  });
});
