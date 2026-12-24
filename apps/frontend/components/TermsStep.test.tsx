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
vi.mock('@/lib/auth/providers/google', () => ({
  clearGoogleAccount: async () => {},
  googleSignIn: { kind: 'rendered', Button: () => null },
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
import { AuthProvider, useAuth } from '@/lib/auth/context';
import { closeAuthSheet, openAuthSheet } from '@/lib/authSheet';
import { isPublicPath } from '@/lib/public-paths';
import { getToasts, removeToast } from '@/lib/toast';
import { setBaseUrl } from '@/vendor/api-client-react/custom-fetch';

/** The accounts that have agreed, by session token. */
let agreed = new Set<string>();
/** What the acceptance answers instead of recording, while set. */
let refuse: (() => Promise<Response>) | null = null;
/** Holds the status answer back, while set. */
let statusGate: Promise<void> | null = null;
let calls: string[] = [];
const count = (route_: string) => calls.filter((call) => call === route_).length;

const SIGN_UP = 'POST /api/auth/sign-up/email';
const POST = 'POST /api/v2/terms/acceptance';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** An account is its email's name, and its token is that name. */
async function server(url: string, init: RequestInit): Promise<Response> {
  const call = `${init.method} ${new URL(url).pathname}`;
  calls.push(call);
  const bearer = new Headers(init.headers).get('authorization')?.replace('Bearer ', '') ?? '';
  const body = init.body ? JSON.parse(init.body as string) : {};
  const account = bearer.replace('jwt-', '');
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
      return json({ token: `jwt-${bearer}` });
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

/** A screen with a question in it and a way to the sign-in sheet. */
function Screen() {
  auth = useAuth();
  const [question, setQuestion] = useState('');
  return (
    <>
      <input data-testid="composer" value={question} onChange={(e) => setQuestion(e.target.value)} />
      <button data-testid="rail-log-in" onClick={() => openAuthSheet('login')} />
    </>
  );
}

function App() {
  const path = useSyncExternalStore(route.subscribe, route.get);
  return (
    <AuthProvider deferGuest={isPublicPath(path)}>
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
  localStorage.setItem('ansari.accessToken', `jwt-${session.token}`);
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
  calls = [];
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
  for (const { id } of getToasts()) removeToast(id);
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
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

  const devices: [string, string, () => void][] = [
    ['a restored account', 'amina', () => restore({ token: 'amina' })],
    ['a new guest', 'guest', () => {}],
    ['a restored guest', 'guest', () => restore({ token: 'guest', firstName: 'Welcome', lastName: 'Guest', isGuest: true })],
    ['a stored guest signed back into', 'guest', storeGuest],
  ];
  it.each(devices)('%s', async (_label, name, prepare) => {
    prepare();
    await start();
    expect(auth.session?.sessionToken).toBe(name);
    expect(at('terms-card')).not.toBeNull();
    expect(at('terms-log-in') !== null).toBe(name === 'guest');
    expect(at('terms-delete-account') !== null).toBe(name !== 'guest');
    cleanup();

    localStorage.clear();
    prepare();
    agreed.add(name);
    await start();
    expect(auth.session?.sessionToken).toBe(name);
    expect(at('terms-card')).toBeNull();
    expect(covered()).toBe(false);
  });

  it('an account named "Welcome Guest" is asked like any other', async () => {
    restore({ token: 'amina', firstName: 'Welcome', lastName: 'Guest' });
    await start();
    expect(auth.isGuest).toBe(true);
    await click('terms-agree');
    expect(at('terms-card')).toBeNull();
    expect(agreed).toEqual(new Set(['amina']));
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
    storeGuest();
    refuse = () => new Promise(() => {});
    await start('/chat/1');
    await click('terms-agree');
    await click('terms-agree');
    expect(count(POST)).toBe(1);
    expect(at('terms-agree')!.getAttribute('aria-busy')).toBe('true');
    await click('terms-log-out');
    expect(route.get()).toBe('/');
    expect(auth.session?.sessionToken).toBe('guest');
    expect(at('terms-log-in')).not.toBeNull();
    expect(at('terms-agree')!.getAttribute('aria-busy')).toBe('false');
  });

  it('logging out without agreeing records nothing, and signing in again asks again', async () => {
    await start();
    await click('terms-log-out');
    expect(auth.isGuest).toBe(true);
    await during(() => void auth.login('amina@x.org', 'password'));
    expect(at('terms-log-out')).not.toBeNull();
    expect(count(POST)).toBe(0);
  });

  it('a completed deletion leads to the guest and its own card', async () => {
    await start();
    await click('terms-delete-account');
    await during(() => void auth.deleteAccount());
    // A public page: the guest is made on leaving it.
    expect(at('terms-card')).toBeNull();
    await during(() => route.go('/'));
    expect(auth.session?.sessionToken).toBe('guest');
    expect(at('terms-log-in')).not.toBeNull();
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
});

describe('with the sign-in sheet', () => {
  it('opens above a guest’s card, and closing it returns to "Log in"', async () => {
    await start();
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

  it('"continue as a guest" in it leads back to the card', async () => {
    await start();
    await click('terms-log-in');
    await click('auth-guest');
    await pass(1_000);
    expect(at('email-input')).toBeNull();
    expect(auth.isGuest).toBe(true);
    expect(at('terms-log-in')).not.toBeNull();
  });

  it('a failed try on the guest’s card is not carried to the account signed in to', async () => {
    await start();
    refuse = async () => json({ detail: 'Failed' }, 500);
    await click('terms-agree');
    expect(at('terms-error')).not.toBeNull();
    await during(() => void auth.login('amina@x.org', 'password'));
    expect(at('terms-log-out')).not.toBeNull();
    expect(at('terms-error')).toBeNull();
  });

  it('signing in from it to an account that has agreed shows no card', async () => {
    agreed.add('amina');
    await start();
    await click('terms-log-in');
    fireEvent.change(at('email-input')!, { target: { value: 'amina@x.org' } });
    fireEvent.change(at('password-input')!, { target: { value: 'password' } });
    await click('auth-submit');
    await pass(1_000);
    expect(auth.session?.sessionToken).toBe('amina');
    expect(at('terms-card')).toBeNull();
    expect(covered()).toBe(false);
  });
});
