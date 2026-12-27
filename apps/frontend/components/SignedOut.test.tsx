// @vitest-environment jsdom
import React, { useSyncExternalStore } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Signed out is a state the app stays in (#484), so no screen may ask for
 * anything that needs an account. Each screen that can be on show at launch is
 * mounted here under the real session provider, storage and transport; `fetch`
 * is a small server, and the router is a path with its parameters.
 */

const route = vi.hoisted(() => {
  type Params = Record<string, string>;
  let now = { path: '/', params: {} as Params };
  const listeners = new Set<() => void>();
  const go = (to: string | { pathname: string; params?: Params }) => {
    const { pathname, params = {} } = typeof to === 'string' ? { pathname: to } : to;
    now = { path: pathname.replace('[id]', params.id ?? ''), params };
    for (const listener of listeners) listener();
  };
  return {
    get: () => now,
    go,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
});
vi.mock('expo-router', async () => {
  const { useEffect } = await import('react');
  const useRoute = () => useSyncExternalStore(route.subscribe, route.get);
  /** Which screen an address is for: two conversations are one screen here. */
  const screenOf = (path: string) => path.split('/')[1];
  return {
    router: { push: route.go, replace: route.go, setParams: () => {}, canGoBack: () => false },
    usePathname: () => useRoute().path,
    // A screen's own, which another screen's arrival does not change.
    useLocalSearchParams: () => {
      const now = useRoute();
      const own = React.useRef(now);
      if (screenOf(now.path) === screenOf(own.current.path)) own.current = now;
      return own.current.params;
    },
    useGlobalSearchParams: () => useRoute().params,
    useCanDismiss: () => false,
    // On arrival, and on each return to the screen's own address.
    useFocusEffect: (effect: () => void | (() => void)) => {
      const { path } = useRoute();
      const focused = path === React.useRef(path).current;
      useEffect(() => (focused ? effect() : undefined), [effect, focused]);
    },
    useIsFocused: () => {
      const { path } = useRoute();
      return screenOf(path) === screenOf(React.useRef(path).current);
    },
  };
});
vi.mock('expo-router/head', () => ({ default: () => null }));

vi.mock('react-native-reanimated', async () => {
  const { FlatList, ScrollView, Text, View } = await import('react-native');
  const chain = (): unknown => new Proxy({}, { get: () => () => chain() });
  const shared = (initial: unknown) => {
    let value = initial;
    return {
      get: () => value,
      set: (next: unknown) => void (value = next),
      get value() {
        return value;
      },
      set value(next: unknown) {
        value = next;
      },
    };
  };
  const useShared = (initial: unknown) => React.useRef(shared(initial)).current;
  const same = (to: unknown) => to;
  return {
    default: { View, Text, ScrollView, FlatList, createAnimatedComponent: same },
    createAnimatedComponent: same,
    Extrapolation: { CLAMP: 'clamp' },
    FadeIn: chain(),
    FadeInDown: chain(),
    FadeOut: chain(),
    LinearTransition: chain(),
    ReduceMotion: { System: 'system' },
    Easing: new Proxy({}, { get: () => () => () => 0 }),
    cubicBezier: () => 'ease-out',
    cancelAnimation: () => {},
    interpolate: () => 0,
    interpolateColor: () => 'transparent',
    runOnJS: same,
    useAnimatedProps: () => ({}),
    useAnimatedReaction: () => {},
    useAnimatedRef: () => ({ current: null }),
    useAnimatedStyle: (style: () => object) => style(),
    useDerivedValue: (value: () => unknown) => shared(value()),
    useReducedMotion: () => true,
    useSharedValue: useShared,
    withDelay: (_ms: number, to: unknown) => to,
    withRepeat: same,
    withSequence: same,
    withSpring: same,
    withTiming: same,
    makeMutable: shared,
  };
});
vi.mock('react-native-worklets', () => ({ scheduleOnRN: (run: () => void) => run() }));
vi.mock('react-native-gesture-handler', async () => {
  const { View } = await import('react-native');
  const chain = (): unknown => new Proxy({}, { get: () => () => chain() });
  return {
    Gesture: { Pan: chain, Tap: chain, Race: chain, Simultaneous: chain },
    GestureDetector: ({ children }: { children: React.ReactNode }) => children,
    GestureHandlerRootView: View,
  };
});
vi.mock('react-native-keyboard-controller', () => ({
  KeyboardController: { dismiss: () => {} },
  useReanimatedKeyboardAnimation: () => ({ height: { value: 0, get: () => 0 }, progress: { value: 0, get: () => 0 } }),
}));
vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock('expo-secure-store', () => ({}));
/** What the next app check answers (#530); null is a check that failed. */
const appCheck = vi.hoisted(() => ({ verdict: null as 'ok' | 'maintenance' | null }));
vi.mock('@/lib/app-check/check', () => ({ askAppCheck: async () => appCheck.verdict }));
vi.mock('@/lib/app-check/store-link', () => ({ openStore: async () => {} }));
vi.mock('expo/fetch', () => ({ fetch: (url: string, init: RequestInit) => fetch(url, init) }));
vi.mock('react-native-svg', () => {
  const none = () => null;
  return { default: none, Circle: none, Defs: none, G: none, LinearGradient: none, Path: none, RadialGradient: none, Rect: none, Stop: none };
});
vi.mock('expo-blur', () => ({ BlurView: () => null }));
vi.mock('expo-glass-effect', () => ({ GlassView: () => null, isLiquidGlassAvailable: () => false }));
vi.mock('expo-linear-gradient', () => ({ LinearGradient: () => null }));
vi.mock('expo-clipboard', () => ({ setStringAsync: async () => {} }));
vi.mock('expo-web-browser', () => ({ openBrowserAsync: async () => {} }));
vi.mock('@expo/vector-icons', () => ({ Feather: () => null }));
vi.mock('@/lib/haptics', () => ({
  tapHaptic: () => {},
  sendHaptic: () => {},
  tickHaptic: () => {},
  doneHaptic: () => {},
  failedHaptic: () => {},
}));
vi.mock('@/components/PressableScale', async () => {
  const { Pressable } = await import('react-native');
  return { PressableScale: Pressable };
});
vi.mock('@/components/AnsariMarkBrass', () => ({ AnsariMarkBrass: () => null }));
vi.mock('@/components/AnsariMarkSpin', () => ({ AnsariMarkSpin: () => null }));
vi.mock('@/components/BrassSendButton', () => ({
  BrassSendButton: ({ onPress, sending }: { onPress: () => void; sending: boolean }) => (
    <button data-testid="send" data-sending={sending} onClick={onPress} />
  ),
}));
vi.mock('@/lib/auth/providers/apple', () => ({ prepareAppleSignIn: () => {}, startAppleSignIn: vi.fn() }));
vi.mock('@/lib/auth/providers/google', () => ({
  clearGoogleAccount: async () => {},
  googleSignIn: { kind: 'rendered', Button: () => null },
}));
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} },
}));

import About from '@/app/about';
import Thread from '@/app/chat/[id]';
import DeleteAccount from '@/app/delete-account';
import ForgotPassword from '@/app/forgot-password';
import Home from '@/app/index';
import Privacy from '@/app/privacy';
import ResetPassword from '@/app/reset-password';
import Share from '@/app/share/[id]';
import Terms from '@/app/terms';
import { AccountChrome } from '@/components/AccountChrome';
import { AppCheckGate } from '@/components/AppCheckGate';
import { AuthSheet } from '@/components/AuthSheet';
import { Sidebar } from '@/components/Sidebar';
import { TermsStepHost } from '@/components/TermsStep';
import { TERMS } from '@/constants/legal';
import { resetAppCheck, runAppCheck } from '@/lib/app-check/state';
import { onSignedInChange, setAccessTokenGetter } from '@/lib/api/auth-bridge';
import { openedFor, resetAskGateForTests, wasOpenedFor } from '@/lib/askGate';
import { AuthProvider, useAuth } from '@/lib/auth/context';
import { holderOf } from '@/lib/auth/jwt-sub';
import { closeAuthSheet, isAuthSheetOpen, openAuthSheet, useAuthSheet } from '@/lib/authSheet';
import { setDraftsShown } from '@/lib/i18n/languages';
import { closeLanguageSheet, isLanguageSheetOpen } from '@/lib/languageSheet';
import { getToasts, removeToast } from '@/lib/toast';
import { setBaseUrl } from '@/vendor/api-client-react/custom-fetch';

type Call = { route: string; bearer: string | null; body: unknown };
let calls: Call[] = [];
const routes = () => calls.map((call) => call.route);
/** Replies that stand in for the server's own, by route. */
let replies: Record<string, () => Promise<Response>> = {};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const ID = '0b0e7a52-9a3e-4f55-8a53-0d6f7a1f3c11';
const SIGN_IN = 'POST /api/auth/sign-in/email';
const SIGN_UP = 'POST /api/auth/sign-up/email';
const TOKEN = 'GET /api/auth/token';
const LIST = 'GET /api/v2/threads';
const CREATE = 'POST /api/v2/threads';
const STATUS = 'GET /api/v2/terms/acceptance';
const AGREE = 'POST /api/v2/terms/acceptance';
/** A token as apps/auth mints one, for an account. */
const jwtOf = (account: string) => `h.${btoa(JSON.stringify({ sub: account }))}.s`;
/** The accounts that have agreed, by their token. */
let agreed = new Set<string>();

async function server(url: string, init: RequestInit = {}): Promise<Response> {
  const name = `${init.method ?? 'GET'} ${new URL(url).pathname}`;
  const bearer = new Headers(init.headers).get('authorization');
  const body = typeof init.body === 'string' ? JSON.parse(init.body) : null;
  calls.push({ route: name, bearer, body });
  const reply = replies[name];
  if (reply) return reply();
  switch (name) {
    case SIGN_IN:
    case SIGN_UP: {
      const account = (body.email as string).startsWith('guest_') ? 'guest' : 'amina';
      return json({ token: account, user: { id: account } });
    }
    case TOKEN:
      return json({ token: jwtOf(bearer!.replace('Bearer ', '')) });
    case AGREE:
      agreed.add(bearer!);
    // The answer is the status.
    case STATUS: {
      const accepted = agreed.has(bearer!);
      const at = accepted ? '2026-12-24T00:00:00.000Z' : null;
      return json({ current_version: TERMS.effectiveDate, accepted, accepted_at: at });
    }
    case CREATE:
      return json({ thread_id: ID });
    case LIST:
      return json([]);
    default:
      return json({ detail: 'Not found' }, 404);
  }
}

let auth!: ReturnType<typeof useAuth>;
let sheet: ReturnType<typeof useAuthSheet> = null;
let queries!: QueryClient;
function Probe() {
  auth = useAuth();
  sheet = useAuthSheet();
  queries = useQueryClient();
  return null;
}

const pass = (ms = 30) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

async function show(node: React.ReactNode, path = '/', params: Record<string, string> = {}) {
  route.go({ pathname: path, params });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <AuthProvider>
        <Probe />
        <AppCheckGate>
          {node}
          <TermsStepHost />
          <AuthSheet />
        </AppCheckGate>
      </AuthProvider>
    </QueryClientProvider>,
  );
  for (let turn = 0; turn < 4; turn += 1) await pass();
}

const storeGuest = () =>
  localStorage.setItem('ansari.guestCredentials', JSON.stringify({ email: 'guest_1@ansari.chat', password: 'Pass-word1!' }));
const text = () => document.body.textContent ?? '';
const field = () => document.querySelector('textarea') as HTMLTextAreaElement;

beforeEach(() => {
  vi.useFakeTimers();
  setBaseUrl('https://api.test');
  calls = [];
  replies = {};
  agreed = new Set();
  localStorage.clear();
  vi.stubGlobal('fetch', server);
});

afterEach(() => {
  act(() => closeAuthSheet());
  cleanup();
  resetAskGateForTests();
  resetAppCheck();
  appCheck.verdict = null;
  setDraftsShown(false);
  for (const { id } of getToasts()) removeToast(id);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  setBaseUrl(null);
});

describe('a screen on show at launch, signed out, asks for nothing that needs an account', () => {
  const THREAD = `/chat/${ID}`;
  const screens: [string, React.ReactNode, string, Record<string, string>][] = [
    ['home', <Home key="s" />, '/', {}],
    ['a conversation', <Thread key="s" />, THREAD, { id: ID }],
    ['a conversation with a question in its address', <Thread key="s" />, THREAD, { id: ID, q: 'What is zakat?' }],
    ['About', <About key="s" />, '/about', {}],
    ['Terms', <Terms key="s" />, '/terms', {}],
    ['Privacy', <Privacy key="s" />, '/privacy', {}],
    ['forgot password', <ForgotPassword key="s" />, '/forgot-password', {}],
    ['reset password', <ResetPassword key="s" />, '/reset-password', {}],
    ['account deletion', <DeleteAccount key="s" />, '/delete-account', {}],
    ['the rail', <Sidebar key="s" />, '/', {}],
    ['the rail as a drawer', <Sidebar key="s" drawer />, '/', {}],
    ['the account corner', <AccountChrome key="s" />, '/', {}],
  ];
  it.each(screens)('%s: no request at all', async (_label, node, path, params) => {
    await show(node, path, params);
    expect(auth.status).toBe('signedOut');
    expect(text()).not.toBe('');
    expect(routes()).toEqual([]);
  });

  it('a shared conversation: its own public requests, with no token', async () => {
    await show(<Share />, `/share/${ID}`, { id: ID });
    expect(calls).toEqual([
      { route: `GET /api/v2/share/${ID}`, bearer: null, body: null },
      { route: `GET /api/v2/share/${ID}/documents`, bearer: null, body: null },
    ]);
  });
});

describe('the address of a conversation, signed out', () => {
  const open = (params: Record<string, string> = {}) => show(<Thread />, `/chat/${ID}`, { id: ID, ...params });

  it('says it needs its account, with "Log in", before any question in the address', async () => {
    await open({ q: 'What is zakat?' });
    expect(screen.getByTestId('thread-signed-out').textContent).toBe('Log in to see this conversationLog in');
    expect(text()).not.toContain('What is zakat?');
    expect(field().readOnly).toBe(true);
    // Nothing to follow up on.
    expect(field().placeholder).toBe('');
    fireEvent.click(screen.getByTestId('thread-log-in'));
    expect(sheet).toBe('login');
  });

  it('while the stored guest is being signed in it is loading, and then loads', async () => {
    storeGuest();
    let answer!: () => void;
    const gate = new Promise<void>((resolve) => (answer = resolve));
    replies[SIGN_IN] = () => gate.then(() => json({ token: 'account', user: { id: 'account' } }));
    await open();
    expect(auth.resuming).toBe(true);
    expect(screen.queryByTestId('thread-signed-out')).toBeNull();
    expect(routes()).toEqual([SIGN_IN]);
    answer();
    await pass();
    await pass();
    expect(auth.isGuest).toBe(true);
    expect(screen.queryByTestId('thread-signed-out')).toBeNull();
    expect(routes()).toContain(`GET /api/v2/threads/${ID}`);
  });

  it('a guest that cannot be signed in: it needs its account, and what was typed is kept', async () => {
    storeGuest();
    localStorage.setItem('ansari.accessToken', 'jwt-old');
    localStorage.setItem('ansari.sessionToken', 'old');
    localStorage.setItem('ansari.userName', JSON.stringify({ isGuest: true }));
    replies[`GET /api/v2/threads/${ID}`] = async () => json({ thread_id: ID, thread_name: 'Zakat', messages: [] });
    await open();
    expect(field().readOnly).toBe(false);
    fireEvent.change(field(), { target: { value: 'And on gold?' } });

    replies[TOKEN] = async () => json({ message: 'no session' }, 401);
    replies[SIGN_IN] = async () => json({ message: 'down' }, 503);
    await act(async () => {
      const { handleUnauthorized } = await import('@/lib/api/auth-bridge');
      await handleUnauthorized();
    });
    await pass();
    expect(auth).toMatchObject({ status: 'signedOut', resuming: false });
    expect(screen.queryByTestId('thread-signed-out')).not.toBeNull();
    expect(field().value).toBe('And on gold?');
    expect(field().readOnly).toBe(true);
  });

  describe('a session that dies while the conversation is on the page', () => {
    const ASKED = 'What is zakat?';
    const READ = `GET /api/v2/threads/${ID}`;
    const drawn = () => text().includes(ASKED);
    const thread = async () =>
      json({ thread_id: ID, thread_name: 'Alms', messages: [{ id: 'm1', role: 'user', content: ASKED }] });
    let signIn!: (reply: Response) => void;

    async function dies(isGuest: boolean) {
      storeGuest();
      localStorage.setItem('ansari.accessToken', jwtOf('guest'));
      localStorage.setItem('ansari.sessionToken', 'old');
      localStorage.setItem('ansari.userName', JSON.stringify({ isGuest }));
      replies[READ] = thread;
      await open();
      expect(drawn()).toBe(true);
      const gate = new Promise<Response>((resolve) => (signIn = resolve));
      replies[SIGN_IN] = () => gate;
      let first = true;
      replies[TOKEN] = async () => {
        if (!first) return json({ token: jwtOf('guest') });
        first = false;
        return json({ message: 'no session' }, 401);
      };
      const { handleUnauthorized } = await import('@/lib/api/auth-bridge');
      await act(async () => void (await handleUnauthorized()));
      await pass();
    }

    it('a guest: it stays drawn while the guest is signed back in to, and until it is read again', async () => {
      await dies(true);
      expect(auth).toMatchObject({ status: 'signedOut', resuming: true });
      expect(drawn()).toBe(true);
      expect(field().readOnly).toBe(true);

      let read!: () => void;
      const gate = new Promise<void>((resolve) => (read = resolve));
      replies[READ] = () => gate.then(thread);
      signIn(json({ token: 'new', user: { id: 'guest' } }));
      await pass();
      await pass();
      expect(auth).toMatchObject({ status: 'signedIn', resuming: false });
      expect(drawn()).toBe(true);
      expect(field().readOnly).toBe(true);
      read();
      await pass();
      expect(drawn()).toBe(true);
      expect(field().readOnly).toBe(false);
    });

    it('a guest that cannot be signed back in to: it goes', async () => {
      await dies(true);
      signIn(json({ message: 'down' }, 503));
      await pass();
      expect(drawn()).toBe(false);
      expect(screen.queryByTestId('thread-signed-out')).not.toBeNull();
    });

    it('a log-out, or a resume that failed: a later resume does not bring it back', async () => {
      const laterResume = async () => {
        replies[SIGN_IN] = () => new Promise(() => {});
        act(() => void auth.resumeGuest());
        await pass();
        expect(auth.resuming).toBe(true);
        expect(drawn()).toBe(false);
      };
      await dies(true);
      signIn(json({ message: 'down' }, 503));
      await pass();
      await laterResume();
      cleanup();

      localStorage.clear();
      signedInGuest();
      replies = { [READ]: thread };
      await open();
      expect(drawn()).toBe(true);
      await act(async () => void (await auth.logout()));
      await pass();
      expect(auth).toMatchObject({ status: 'signedOut', resuming: false });
      await laterResume();
    });

    it('another conversation opened meanwhile does not show it', async () => {
      await dies(true);
      const other = ID.replace('0b', '1c');
      act(() => route.go({ pathname: '/chat/[id]', params: { id: other } }));
      await pass();
      expect(auth.resuming).toBe(true);
      expect(drawn()).toBe(false);
    });

    it('someone else signs in meanwhile: they never see it', async () => {
      await dies(true);
      replies[READ] = () => new Promise(() => {});
      replies[TOKEN] = async () => json({ token: jwtOf('amina') });
      replies[SIGN_IN] = async () => json({ token: 'amina', user: { id: 'amina' } });
      await act(async () => void (await auth.login('amina@example.com', 'Pass-word1!')));
      await pass();
      expect(auth).toMatchObject({ status: 'signedIn', isGuest: false });
      expect(drawn()).toBe(false);
    });

    it('a real account: it goes at once, also while a stored guest is being signed in', async () => {
      await dies(false);
      expect(drawn()).toBe(false);
      act(() => void auth.resumeGuest());
      await pass();
      expect(auth.resuming).toBe(true);
      expect(drawn()).toBe(false);
    });
  });
});

// The drawer: the same rail, always at its full width.
describe('the rail, signed out', () => {
  const EMPTY = 'Your questions will collect here.';

  it('shows its empty state, and no row for the question in the address', async () => {
    await show(<Sidebar drawer />, `/chat/${ID}`, { id: ID, q: 'What is zakat?' });
    expect(text()).toContain(EMPTY);
    expect(text()).not.toContain('What is zakat?');
  });

  it('while the stored guest is being signed in it is not called empty; then its list is read', async () => {
    storeGuest();
    let answer!: () => void;
    const gate = new Promise<void>((resolve) => (answer = resolve));
    replies[SIGN_IN] = () => gate.then(() => json({ token: 'account', user: { id: 'account' } }));
    await show(<Sidebar drawer />);
    expect(text()).not.toContain(EMPTY);
    expect(routes()).not.toContain(LIST);
    answer();
    await pass();
    await pass();
    expect(routes()).toContain(LIST);
    expect(text()).toContain(EMPTY);
  });
});

const ZAKAT = 'What is zakat?';
const click = async (testID: string) => {
  fireEvent.click(screen.getByTestId(testID));
  for (let turn = 0; turn < 4; turn += 1) await pass();
};
const type = async (question: string) => {
  fireEvent.change(field(), { target: { value: question } });
  await click('send');
};
const sending = () => screen.getByTestId('send').dataset.sending === 'true';
const card = () => screen.queryByTestId('terms-card');
/** The question drawn at the head of the page, as the exit draws it. */
const leaving = (question = ZAKAT) =>
  [...document.querySelectorAll('div')].some((node) => !node.children.length && node.textContent === question);
/** The threads asked for, by the question each was made with. */
const created = () => calls.filter((call) => call.route === CREATE).map((call) => call.body);
const signedInGuest = (name = 'guest') => {
  storeGuest();
  localStorage.setItem('ansari.accessToken', jwtOf(name));
  localStorage.setItem('ansari.sessionToken', name);
  localStorage.setItem('ansari.userName', JSON.stringify({ isGuest: name === 'guest' }));
};

/** Somebody else is held from this moment, and nothing has been drawn since. */
const nowHeld = (account: string) => setAccessTokenGetter(() => jwtOf(account));

describe('a question asked at home', () => {
  const suggestion = () => screen.getAllByRole('button').find((button) => /\?$/.test(button.textContent ?? ''))!;

  it('a visitor: the card first, then the guest, its agreement and one conversation, and only then the exit', async () => {
    await show(<Home />);
    await type(ZAKAT);
    expect(card()).not.toBeNull();
    expect(routes()).toEqual([]);
    expect(leaving()).toBe(false);
    expect(field().value).toBe(ZAKAT);
    expect(sending()).toBe(true);

    await click('terms-agree');
    expect(routes()).toEqual([SIGN_UP, TOKEN, AGREE, CREATE]);
    expect(calls.at(-1)!.bearer).toBe(`Bearer ${jwtOf('guest')}`);
    expect(created()).toEqual([{ name: ZAKAT }]);
    expect(field().value).toBe('');
    expect(leaving()).toBe(true);
    await pass(1_000);
    expect(route.get()).toEqual({ path: `/chat/${ID}`, params: { id: ID, q: ZAKAT } });
  });

  it('"Not now": the typed question is still in the composer, and can be sent again', async () => {
    await show(<Home />);
    await type(ZAKAT);
    await click('terms-not-now');
    expect(field().value).toBe(ZAKAT);
    expect(sending()).toBe(false);
    expect(routes()).toEqual([]);
    await click('send');
    expect(card()).not.toBeNull();
  });

  it('a suggested question: the same card; "Not now" puts it in the composer, before what is typed', async () => {
    await show(<Home />);
    const question = suggestion().textContent!;
    fireEvent.change(field(), { target: { value: 'my own words' } });
    await act(async () => void fireEvent.click(suggestion()));
    await pass();
    expect(card()).not.toBeNull();
    expect(field().value).toBe('my own words');
    await click('terms-not-now');
    expect(field().value).toBe(`${question}\nmy own words`);

    // Once more, and agreed to: it goes, and what is typed stays.
    await act(async () => void fireEvent.click(suggestion()));
    await pass();
    await click('terms-agree');
    expect(created()).toEqual([{ name: question }]);
    expect(field().value).toBe(`${question}\nmy own words`);
  });

  it('whoever has agreed: gone in the same moment, with no request but the conversation', async () => {
    signedInGuest();
    agreed.add(`Bearer ${jwtOf('guest')}`);
    await show(<Home />);
    const before = routes().length;
    fireEvent.change(field(), { target: { value: ZAKAT } });
    fireEvent.click(screen.getByTestId('send'));
    // Before any time has passed.
    expect(leaving()).toBe(true);
    expect(field().value).toBe('');
    await pass();
    expect(routes().slice(before)[0]).toBe(CREATE);
    expect(routes()).not.toContain(AGREE);
  });

  it('a status on its way: the composer waits with the question in it, and the page is not left', async () => {
    signedInGuest();
    replies[STATUS] = () => new Promise(() => {});
    await show(<Home />);
    await type(ZAKAT);
    expect(sending()).toBe(true);
    expect(field().value).toBe(ZAKAT);
    expect(leaving()).toBe(false);
    expect(card()).toBeNull();
    // The page is not frozen: what is typed meanwhile stays.
    fireEvent.change(field(), { target: { value: `${ZAKAT} And on gold?` } });
    await pass(3_000);
    expect(leaving()).toBe(true);
    expect(created()).toEqual([{ name: ZAKAT }]);
    expect(field().value).toBe(`${ZAKAT} And on gold?`);
  });

  it('back from the terms with a question still waiting: a second one is not taken', async () => {
    signedInGuest();
    replies[STATUS] = () => new Promise(() => {});
    await show(<Home />);
    await type(ZAKAT);
    await act(async () => route.go('/terms'));
    await act(async () => route.go('/'));
    await act(async () => void fireEvent.click(suggestion()));
    expect(field().value).toBe(ZAKAT);
    await pass(3_000);
    expect(created()).toEqual([{ name: ZAKAT }]);
  });

  it('a stored guest that cannot be reached: the notice, no card, and "Try again" asks the same question', async () => {
    storeGuest();
    replies[SIGN_IN] = async () => json({ message: 'down' }, 503);
    await show(<Home />);
    await type(ZAKAT);
    expect(card()).toBeNull();
    const [notice] = getToasts();
    expect(notice?.message).toBe("Couldn't start that question");
    expect(field().value).toBe(ZAKAT);
    expect(sending()).toBe(false);

    replies = {};
    agreed.add(`Bearer ${jwtOf('guest')}`);
    await act(async () => notice!.action!.onPress());
    for (let turn = 0; turn < 4; turn += 1) await pass();
    expect(created()).toEqual([{ name: ZAKAT }]);
    expect(routes()).not.toContain(SIGN_UP);
    // It has gone, so the composer does not still hold it.
    expect(field().value).toBe('');
  });

  it('the conversation cannot be started: the notice, and "Try again" shows no second card', async () => {
    replies[CREATE] = async () => json({ detail: 'down' }, 503);
    await show(<Home />);
    await type(ZAKAT);
    await click('terms-agree');
    const [notice] = getToasts();
    expect(notice?.message).toBe("Couldn't start that question");
    expect(leaving()).toBe(false);

    replies = {};
    await act(async () => notice!.action!.onPress());
    await pass(1_000);
    expect(card()).toBeNull();
    expect(routes().filter((name) => name === AGREE)).toHaveLength(1);
    expect(created()).toHaveLength(2);
    expect(route.get().path).toBe(`/chat/${ID}`);
  });

  it('"Log in" from the card: sent from that account, and no guest is made', async () => {
    agreed.add(`Bearer ${jwtOf('amina')}`);
    await show(<Home />);
    await type(ZAKAT);
    await click('terms-log-in');
    await act(async () => auth.login('amina@x.org', 'password'));
    for (let turn = 0; turn < 4; turn += 1) await pass();
    expect(created()).toHaveLength(1);
    expect(calls.find((call) => call.route === CREATE)!.bearer).toBe(`Bearer ${jwtOf('amina')}`);
    expect(routes()).not.toContain(SIGN_UP);
  });

  it('a log-out while it waits: not sent, and still in the composer', async () => {
    signedInGuest();
    await show(<Home />);
    await type(ZAKAT);
    expect(card()).not.toBeNull();
    await act(async () => auth.logout());
    await pass(5_000);
    expect(created()).toEqual([]);
    expect(field().value).toBe(ZAKAT);
    expect(sending()).toBe(false);
  });
});

describe('another account signed in while the conversation is being made', () => {
  const switched = async (ends: () => Response, meanwhile: () => Promise<void>) => {
    signedInGuest();
    agreed.add(`Bearer ${jwtOf('guest')}`);
    let answer!: () => void;
    const answered = new Promise<void>((resolve) => (answer = resolve));
    replies[CREATE] = async () => {
      await answered;
      return ends();
    };
    await show(<Home />);
    await type(ZAKAT);
    expect(leaving()).toBe(true);
    await act(meanwhile);
    await pass();
    answer();
    await pass(2_000);
  };
  const logIn = () => auth.login('amina@x.org', 'password');

  it.each([
    ['made', () => json({ thread_id: ID }), logIn],
    ['refused', () => json({ detail: 'down' }, 503), logIn],
    ['refused as expired', () => json({ detail: 'expired' }, 401), logIn],
    ['made, after a log-out', () => json({ thread_id: ID }), () => auth.logout()],
  ])('%s: the page stays, with the question in the composer, and no hand-off', async (_label, ends, meanwhile) => {
    await switched(ends, meanwhile);
    expect(route.get().path).toBe('/');
    expect(leaving()).toBe(false);
    expect(field().value).toBe(ZAKAT);
    expect(getToasts()).toEqual([]);
    expect(wasOpenedFor(ID, ZAKAT)).toBe(false);
    // The question went out once, as the guest.
    expect(calls.filter((call) => call.route === CREATE).map((call) => call.bearer)).toEqual([`Bearer ${jwtOf('guest')}`]);
  });

  it('refused as expired: the account that signed in stays signed in, on screen and in storage', async () => {
    await switched(() => json({ detail: 'expired' }, 401), logIn);
    expect(auth.status).toBe('signedIn');
    expect(auth.session?.sessionToken).toBe('amina');
    expect(localStorage.getItem('ansari.sessionToken')).toBe('amina');
    expect(routes()).not.toContain('POST /api/auth/sign-out');
  });

  it('signed in during the exit, after it was made: the same', async () => {
    signedInGuest();
    agreed.add(`Bearer ${jwtOf('guest')}`);
    await show(<Home />);
    fireEvent.change(field(), { target: { value: ZAKAT } });
    fireEvent.click(screen.getByTestId('send'));
    await pass(5);
    expect(created()).toHaveLength(1);
    expect(route.get().path).toBe('/');
    await act(logIn);
    await pass(2_000);
    expect(route.get().path).toBe('/');
    expect(field().value).toBe(ZAKAT);
  });

  it('two on their way, with the change between them: each is held to its own account', async () => {
    signedInGuest();
    agreed.add(`Bearer ${jwtOf('guest')}`);
    agreed.add(`Bearer ${jwtOf('amina')}`);
    const answers: (() => void)[] = [];
    replies[CREATE] = () => new Promise((resolve) => answers.push(() => resolve(json({ thread_id: ID }))));
    await show(<Home />);
    await type(ZAKAT);
    await act(async () => route.go('/about'));
    await act(logIn);
    await act(async () => route.go('/'));
    await type('And on gold?');
    expect(answers).toHaveLength(2);

    // The guest's, while the account's own is the latest one asked.
    answers[0]!();
    await pass(2_000);
    expect(route.get().path).toBe('/');
    expect(wasOpenedFor(ID, ZAKAT)).toBe(false);
    expect(field().value).toBe(ZAKAT);

    answers[1]!();
    await pass(2_000);
    expect(route.get()).toEqual({ path: `/chat/${ID}`, params: { id: ID, q: 'And on gold?' } });
    expect(wasOpenedFor(ID, 'And on gold?')).toBe(true);
  });

  it('signed in between the gate and the request: no conversation is made, and the question is back', async () => {
    signedInGuest();
    agreed.add(`Bearer ${jwtOf('guest')}`);
    await show(<Home />);
    fireEvent.change(field(), { target: { value: ZAKAT } });
    fireEvent.click(screen.getByTestId('send'));
    expect(field().value).toBe('');
    expect(created()).toEqual([]);
    nowHeld('amina');
    await pass(2_000);
    expect(created()).toEqual([]);
    expect(route.get().path).toBe('/');
    expect(leaving()).toBe(false);
    expect(field().value).toBe(ZAKAT);
    expect(getToasts()).toEqual([]);
  });

  it('the same account: handed off', async () => {
    await switched(() => json({ thread_id: ID }), async () => {});
    expect(route.get().path).toBe(`/chat/${ID}`);
  });
});

describe('a blocking screen takes the app\u2019s place (#530)', () => {
  const answers = (verdict: 'ok' | 'maintenance') => {
    appCheck.verdict = verdict;
    return act(() => runAppCheck());
  };
  /** Maintenance ends, and a good while passes. */
  const back = async () => {
    expect(screen.getByTestId('blocking-maintenance')).toBeTruthy();
    expect(field()).toBeNull();
    await answers('ok');
    await pass(12_000);
  };
  /** Home as at a fresh start, and nothing on its way. */
  const atRest = () => {
    expect(route.get()).toEqual({ path: '/', params: {} });
    expect(leaving()).toBe(false);
    expect(field().value).toBe('');
    expect(sending()).toBe(false);
    expect(card()).toBeNull();
    expect(getToasts()).toEqual([]);
    expect(wasOpenedFor(ID, ZAKAT)).toBe(false);
  };
  const agreedGuest = () => {
    signedInGuest();
    agreed.add(`Bearer ${jwtOf('guest')}`);
  };

  it.each([
    ['made', () => json({ thread_id: ID })],
    ['refused', () => json({ detail: 'down' }, 503)],
  ])('while the conversation is being made, which is then %s: nothing opens, no notice', async (_label, ends) => {
    for (const late of [false, true]) {
      agreedGuest();
      let answer!: () => void;
      replies[CREATE] = () => new Promise((resolve) => (answer = () => resolve(ends())));
      await show(<Home />);
      await type(ZAKAT);
      expect(leaving()).toBe(true);
      await answers('maintenance');
      // The answer comes under the screen, or once the app is back.
      if (!late) answer();
      await pass(1_000);
      expect(route.get().path).toBe('/');
      expect(getToasts()).toEqual([]);
      await back();
      if (late) answer();
      await pass(2_000);
      atRest();
      expect(created()).toEqual([{ name: ZAKAT }]);
      cleanup();
      calls = [];
    }
  });

  it('during the exit, once it was made: nothing opens', async () => {
    agreedGuest();
    await show(<Home />);
    fireEvent.change(field(), { target: { value: ZAKAT } });
    fireEvent.click(screen.getByTestId('send'));
    await pass(5);
    expect(created()).toHaveLength(1);
    await answers('maintenance');
    await pass(1_000);
    expect(route.get().path).toBe('/');
    await back();
    atRest();
  });

  it('on a visitor\u2019s card: no card and nothing sent, and the next question is asked about afresh', async () => {
    await show(<Home />);
    await type(ZAKAT);
    expect(card()).not.toBeNull();
    await answers('maintenance');
    await back();
    atRest();
    expect(routes()).toEqual([]);
    await type(ZAKAT);
    expect(card()).not.toBeNull();
    await click('terms-agree');
    expect(created()).toEqual([{ name: ZAKAT }]);
  });

  it('while "I agree" is being answered: nothing sent, and the sign-in sheet can open again', async () => {
    let answer!: () => void;
    replies[AGREE] = () => new Promise((resolve) => (answer = () => resolve(json({ detail: 'down' }, 503))));
    await show(<Home />);
    await type(ZAKAT);
    await click('terms-agree');
    expect(routes()).toEqual([SIGN_UP, TOKEN, AGREE]);
    await answers('maintenance');
    act(() => openAuthSheet('login'));
    expect(sheet).toBe('login');
    act(closeAuthSheet);
    answer();
    await back();
    atRest();
    expect(created()).toEqual([]);
  });

  // The side menu opens these a moment after it has begun to close.
  it.each([
    ['Log in', isAuthSheetOpen],
    ['Language', isLanguageSheetOpen],
  ])('between a tap on "%s" in the side menu and its sheet: the sheet does not come back', async (name, isOpen) => {
    setDraftsShown(true);
    await show(<Sidebar drawer onNavigate={() => {}} />);
    const tap = () => fireEvent.click(screen.getAllByRole('button', { name })[0]!);
    // Left alone, it opens.
    tap();
    expect(isOpen()).toBe(false);
    await pass(300);
    expect(isOpen()).toBe(true);
    act(closeAuthSheet);
    act(closeLanguageSheet);

    tap();
    await answers('maintenance');
    await pass(300);
    await answers('ok');
    await pass(300);
    expect(isOpen()).toBe(false);
  });

  it('while the status is awaited: nothing sent', async () => {
    signedInGuest();
    replies[STATUS] = () => new Promise(() => {});
    await show(<Home />);
    await type(ZAKAT);
    expect(sending()).toBe(true);
    await answers('maintenance');
    await back();
    atRest();
    expect(created()).toEqual([]);
  });
});

describe('a conversation that is given up on while it is being made (#535)', () => {
  /** The request for it, which ends as a real one does when it is aborted. */
  let request: AbortSignal | null;
  let answer: () => void;
  const making = async () => {
    signedInGuest();
    agreed.add(`Bearer ${jwtOf('guest')}`);
    request = null;
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      const reply = await server(url, init);
      if (calls.at(-1)?.route !== CREATE) return reply;
      const signal = init.signal!;
      request = signal;
      return new Promise<Response>((resolve, reject) => {
        answer = () => resolve(reply);
        signal.addEventListener('abort', () => reject(signal.reason));
      });
    });
    await show(<Home />);
    await type(ZAKAT);
    expect(leaving()).toBe(true);
    expect(request!.aborted).toBe(false);
  };
  /** At once, and not when an answer would have come. */
  const isBack = () => {
    expect(request!.aborted).toBe(true);
    expect(route.get().path).toBe('/');
    expect(leaving()).toBe(false);
    expect(field().value).toBe(ZAKAT);
    expect(sending()).toBe(false);
    expect(getToasts()).toEqual([]);
  };
  const asGuestAgain = async () => {
    await auth.logout();
    await auth.resumeGuest();
  };

  it.each([
    ['a log-out', () => auth.logout()],
    ['another account signed in', () => auth.login('amina@x.org', 'password')],
    ['a log-out, and the same guest again', asGuestAgain],
  ])('%s: the request is aborted, and the question is back with no notice', async (_label, change) => {
    await making();
    await act(change);
    await pass();
    isBack();
    // Nothing is asked for again, and a late answer opens nothing.
    answer();
    await pass(2_000);
    isBack();
    expect(created()).toHaveLength(1);
  });

  it('a blocking screen: the request is aborted, and home comes back at rest', async () => {
    await making();
    appCheck.verdict = 'maintenance';
    await act(() => runAppCheck());
    expect(request!.aborted).toBe(true);
    await pass(1_000);
    expect(getToasts()).toEqual([]);
    appCheck.verdict = 'ok';
    await act(() => runAppCheck());
    await pass(1_000);
    expect(route.get().path).toBe('/');
    expect(field().value).toBe('');
  });

  it('left alone, or with its token refreshed: it is not aborted, and is handed off', async () => {
    await making();
    await act(() => auth.checkSession());
    await pass();
    expect(request!.aborted).toBe(false);
    answer();
    await pass(2_000);
    expect(route.get().path).toBe(`/chat/${ID}`);
  });

  it('made, and the same guest signed in again during the exit: nothing opens', async () => {
    signedInGuest();
    agreed.add(`Bearer ${jwtOf('guest')}`);
    await show(<Home />);
    fireEvent.change(field(), { target: { value: ZAKAT } });
    fireEvent.click(screen.getByTestId('send'));
    await pass(5);
    expect(created()).toHaveLength(1);
    await act(asGuestAgain);
    await pass(2_000);
    expect(auth.status).toBe('signedIn');
    expect(route.get().path).toBe('/');
    expect(field().value).toBe(ZAKAT);
  });

  it('one given up on does not end the next one', async () => {
    await making();
    await act(asGuestAgain);
    await pass();
    const first = request;
    await click('send');
    expect(created()).toHaveLength(2);
    expect(request).not.toBe(first);
    expect(request!.aborted).toBe(false);
    answer();
    await pass(2_000);
    expect(route.get().path).toBe(`/chat/${ID}`);
  });
});

describe('who is told that the session is changing (#535)', () => {
  let told: string[];
  let off: () => void;
  beforeEach(() => {
    told = [];
    off = onSignedInChange((change) => void told.push(`${change} ${auth?.session?.sessionToken ?? 'nobody'}`));
  });
  afterEach(() => off());
  /** What was told since the last look. */
  const since = () => told.splice(0).map((line) => line.split(' ')[0]);

  it('a start with nobody signed in, a refresh and a repeated log-out are no change', async () => {
    await show(null);
    expect(since()).toEqual([]);
    await act(() => auth.login('amina@x.org', 'password'));
    expect(since()).toEqual(['changed']);
    const sent = calls.length;
    await act(() => auth.checkSession());
    expect(calls).toHaveLength(sent + 1);
    expect(since()).toEqual([]);
    await act(() => auth.logout());
    expect(since()).toEqual(['leaving', 'changed']);
    await act(() => auth.logout());
    expect(since()).toEqual(['leaving']);
  });

  it('a session restored at the start, and one found dead: each is a change, and nobody is leaving', async () => {
    signedInGuest('amina');
    await show(null);
    expect(since()).toEqual(['changed']);
    replies[TOKEN] = async () => json({}, 401);
    await act(() => auth.checkSession());
    expect(since()).toEqual(['changed']);
    expect(auth.session).toBeNull();
  });

  it('one that fails holds back neither the others nor the log-out', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await show(null);
    await act(() => auth.login('amina@x.org', 'password'));
    off();
    const offFailing = onSignedInChange(() => {
      throw new TypeError('private');
    });
    off = onSignedInChange((change) => void told.push(change));
    since();
    await act(() => auth.logout());
    expect(since()).toEqual(['leaving', 'changed']);
    expect(auth.status).toBe('signedOut');
    expect(warned.mock.calls.flat().join(' ')).not.toContain('private');
    offFailing();
    warned.mockRestore();
  });
});

describe('the question in a conversation\u2019s address', () => {
  const SEND = `POST /api/v2/threads/${ID}/chat`;
  const READ = `GET /api/v2/threads/${ID}`;
  const sent = () => calls.filter((call) => call.route === SEND);
  const thread = (messages: object[]) => async () => json({ thread_id: ID, thread_name: 'Alms', messages });
  /** The still empty conversation is read again, and has changed. */
  const readAgain = async (name: string) => {
    replies[READ] = async () => json({ thread_id: ID, thread_name: name, messages: [] });
    const before = calls.filter((call) => call.route === READ).length;
    await act(async () => void queries.invalidateQueries());
    await pass();
    expect(calls.filter((call) => call.route === READ).length).toBeGreaterThan(before);
  };
  /** The thread screen alone, at an address with a question in it. */
  const open = async (messages: object[] = []) => {
    signedInGuest();
    replies[READ] = thread(messages);
    await show(<Thread />, `/chat/${ID}`, { id: ID, q: ZAKAT });
  };
  const agree = () => agreed.add(`Bearer ${jwtOf('guest')}`);
  /** Whether the question was on the page the first time the thread was. */
  let drawnAtFirst: boolean | null = null;
  function LatestThread() {
    React.useLayoutEffect(() => {
      drawnAtFirst ??= leaving();
    });
    return <Thread />;
  }

  /** A guest at home, whose question has just been let through and given a conversation. */
  const fromHome = async (conversation = ID, question = ZAKAT) => {
    signedInGuest();
    replies[READ] = thread([]);
    function Screens() {
      const { path } = useSyncExternalStore(route.subscribe, route.get);
      return path === '/' ? null : <LatestThread />;
    }
    await show(<Screens />);
    drawnAtFirst = null;
    calls = [];
    openedFor(conversation, question);
  };
  const visit = async () => {
    act(() => route.go({ pathname: '/chat/[id]', params: { id: ID, q: ZAKAT } }));
    for (let turn = 0; turn < 3; turn += 1) await pass();
  };

  it('let through by home: drawn in the first frame and sent once, with no second check', async () => {
    await fromHome();
    await visit();
    expect(drawnAtFirst).toBe(true);
    // This guest has not agreed: a second check would show the card.
    expect(card()).toBeNull();
    expect(sent()).toHaveLength(1);
    expect(routes().filter((name) => name === STATUS)).toEqual([]);
  });

  it('opened by hand, by a guest who has not agreed: nothing drawn, the card, and sent once after "I agree"', async () => {
    await open();
    expect(card()).not.toBeNull();
    expect(sent()).toEqual([]);
    expect(leaving()).toBe(false);
    await readAgain('Zakat');
    expect(sending()).toBe(true);
    await click('terms-agree');
    expect(card()).toBeNull();
    expect(sent()).toHaveLength(1);
    expect(JSON.stringify(sent()[0]!.body)).toContain(ZAKAT);
    expect(leaving()).toBe(true);
    expect(field().value).toBe('');
  });

  it('opened by hand, then "Not now": in the composer, not drawn, and not sent again by itself', async () => {
    await open();
    await click('terms-not-now');
    expect(field().value).toBe(ZAKAT);
    expect(leaving()).toBe(false);
    await readAgain('Zakat');
    expect(card()).toBeNull();
    expect(sent()).toEqual([]);
  });

  it('opened by hand, by a guest who has agreed: sent once, with no card', async () => {
    agree();
    await open();
    await pass();
    expect(card()).toBeNull();
    expect(sent()).toHaveLength(1);
    expect(leaving()).toBe(true);
  });

  it.each([
    ['another conversation', ID.replace('0b', '1c'), ZAKAT],
    ['another question', ID, 'And on gold?'],
  ])('a mark left for %s does not let it through', async (_label, conversation, question) => {
    await fromHome(conversation, question);
    await visit();
    expect(drawnAtFirst).toBe(false);
    expect(card()).not.toBeNull();
    expect(sent()).toEqual([]);
  });

  it('a mark left by an account that has gone does not let it through', async () => {
    await fromHome();
    await act(async () => void (await auth.login('amina@example.com', 'Pass-word1!')));
    await pass();
    await visit();
    expect(drawnAtFirst).toBe(false);
    expect(sent()).toEqual([]);
  });

  it('let through for a guest, with another account held when the conversation opens: not sent', async () => {
    await fromHome();
    await act(async () => void (await auth.login('amina@example.com', 'Pass-word1!')));
    await pass();
    openedFor(ID, ZAKAT, holderOf(jwtOf('guest')));
    await visit();
    expect(drawnAtFirst).toBe(false);
    expect(sent()).toEqual([]);
  });

  it('let through by home, and another account held before the first message goes: not sent', async () => {
    await fromHome();
    let land!: () => void;
    const landed = new Promise<void>((resolve) => (land = resolve));
    replies[READ] = async () => {
      await landed;
      return thread([])();
    };
    await visit();
    expect(drawnAtFirst).toBe(true);
    nowHeld('amina');
    land();
    for (let turn = 0; turn < 4; turn += 1) await pass();
    expect(sent()).toEqual([]);
    // It was tried, as the guest: it is offered again, in the thread and by no toast.
    expect(getToasts()).toEqual([]);
    expect(screen.getAllByRole('button').some((node) => node.getAttribute('aria-label')?.includes(ZAKAT))).toBe(true);
  });

  it.each([
    ['signs in there', async () => auth.login('amina@x.org', 'password')],
    ['signs in there to an account that owes agreement', async () => {
      agreed.clear();
      await auth.login('amina@x.org', 'password');
    }],
    ['stays signed in, and the conversation is read only then', null],
  ])('the reader has gone to another page and %s: not sent from there, and once on return', async (_label, signIn) => {
    let land!: () => void;
    const landed = new Promise<void>((resolve) => (land = resolve));
    agreed.add(`Bearer ${jwtOf('amina')}`);
    if (!signIn) signedInGuest('amina');
    replies[READ] = async () => {
      if (!signIn) await landed;
      return thread([])();
    };
    await show(<Thread />, `/chat/${ID}`, { id: ID, q: ZAKAT });
    await act(async () => route.go('/about'));
    if (signIn) await act(signIn);
    land();
    for (let turn = 0; turn < 4; turn += 1) await pass();
    expect(routes()).toContain(READ);
    // An account that owes agreement has its own card, whoever asks nothing.
    if (card()) await click('terms-agree');
    await pass(5_000);
    expect(card()).toBeNull();
    expect(sent()).toEqual([]);

    await act(async () => route.go({ pathname: '/chat/[id]', params: { id: ID, q: ZAKAT } }));
    for (let turn = 0; turn < 4; turn += 1) await pass();
    expect(sent()).toHaveLength(1);
    await act(async () => route.go('/about'));
    await act(async () => route.go({ pathname: '/chat/[id]', params: { id: ID, q: ZAKAT } }));
    await pass(5_000);
    expect(sent()).toHaveLength(1);
  });

  it('let through by home, and left before it was read: not sent from the other page, and once on return', async () => {
    await fromHome();
    let land!: () => void;
    const landed = new Promise<void>((resolve) => (land = resolve));
    replies[READ] = async () => {
      await landed;
      return thread([])();
    };
    await visit();
    expect(routes()).toContain(READ);
    await act(async () => route.go('/about'));
    land();
    await pass(5_000);
    expect(sent()).toEqual([]);
    expect(card()).toBeNull();
    await visit();
    // Through home's own check, so with no card, though this guest has not agreed.
    expect(card()).toBeNull();
    expect(sent()).toHaveLength(1);
  });

  it('a mark counts once: the same address opened again is asked about', async () => {
    await fromHome();
    replies[SEND] = async () => json({ detail: 'down' }, 503);
    await visit();
    expect(sent()).toHaveLength(1);
    act(() => route.go('/'));
    await visit();
    expect(card()).not.toBeNull();
    expect(sent()).toHaveLength(1);
  });

  it('a reload once the question has landed: drawn, offered again, and not sent', async () => {
    agree();
    await open([{ id: 'm1', role: 'user', content: ZAKAT }]);
    await pass(5_000);
    expect(sent()).toEqual([]);
    expect(leaving()).toBe(true);
    expect(screen.getAllByRole('button').some((node) => node.getAttribute('aria-label')?.includes(ZAKAT))).toBe(true);
  });
});

describe('a read on its way when another account signs in (#535)', () => {
  const READ = `GET /api/v2/threads/${ID}`;
  it.each([
    ['the list', <Sidebar key="s" />, '/', LIST, (name: string) => json([{ thread_id: ID, thread_name: name, updated_at: '2026-12-24T00:00:00.000Z' }])],
    [
      'a conversation',
      <Thread key="s" />,
      `/chat/${ID}`,
      READ,
      (name: string) => json({ thread_id: ID, thread_name: name, messages: [{ id: 'm1', role: 'user', content: name }] }),
    ],
  ])('%s: its answer is not shown to them', async (_label, node, path, route, reply) => {
    signedInGuest();
    let land!: () => void;
    const landed = new Promise<void>((resolve) => (land = resolve));
    replies[route] = async () => (await landed, reply('Of the guest'));
    await show(node, path, { id: ID });
    expect(calls.filter((call) => call.route === route)).toHaveLength(1);
    replies[route] = async () => reply('Of Amina');
    await act(async () => void (await auth.login('amina@example.com', 'Pass-word1!')));
    land();
    for (let turn = 0; turn < 4; turn += 1) await pass();
    // What the screens draw from. The rail's rows themselves are not laid out here.
    const known = JSON.stringify(queries.getQueryCache().getAll().map((query) => query.state.data));
    expect(known).toContain('Of Amina');
    expect(known).not.toContain('Of the guest');
    expect(text()).not.toContain('Of the guest');
  });
});

describe('a follow-up in a conversation', () => {
  const SEND = `POST /api/v2/threads/${ID}/chat`;
  const READ = `GET /api/v2/threads/${ID}`;
  const messages = [{ id: 'm1', role: 'user', content: 'First question' }];
  /** The home screen and the thread, as the address has them. */
  function Screens() {
    const { path } = useSyncExternalStore(route.subscribe, route.get);
    return path === '/' ? <Home /> : <Thread />;
  }
  const open = async (params: Record<string, string> = {}) => {
    signedInGuest();
    replies[READ] = async () => json({ thread_id: ID, thread_name: 'Zakat', messages });
    await show(<Screens />, `/chat/${ID}`, { id: ID, ...params });
  };
  const sent = () => calls.filter((call) => call.route === SEND);
  const retry = () => screen.getAllByRole('button').find((node) => node.getAttribute('aria-label')?.includes('First question'))!;

  it('a guest who has not agreed: the card, then it is sent once', async () => {
    await open();
    await type('And on gold?');
    expect(card()).not.toBeNull();
    expect(field().value).toBe('And on gold?');
    expect(sending()).toBe(true);
    expect(sent()).toEqual([]);
    await click('terms-agree');
    expect(sent()).toHaveLength(1);
    expect(JSON.stringify(sent()[0]!.body)).toContain('And on gold?');
    expect(field().value).toBe('');
  });

  it('"Not now": not sent, and still in the composer', async () => {
    await open();
    await type('And on gold?');
    await click('terms-not-now');
    expect(sent()).toEqual([]);
    expect(field().value).toBe('And on gold?');
    expect(sending()).toBe(false);
  });

  it('a question tried again: the same card, and "Not now" puts it in the composer', async () => {
    // Asked at home, and never answered.
    await open({ q: 'First question' });
    await act(async () => void fireEvent.click(retry()));
    await pass();
    expect(card()).not.toBeNull();
    expect(sent()).toEqual([]);
    await click('terms-not-now');
    expect(field().value).toBe('First question');
    await click('send');
    await click('terms-agree');
    expect(sent()).toHaveLength(1);
  });

  it('whoever has agreed: sent in the same moment', async () => {
    agreed.add(`Bearer ${jwtOf('guest')}`);
    await open();
    fireEvent.change(field(), { target: { value: 'And on gold?' } });
    fireEvent.click(screen.getByTestId('send'));
    expect(field().value).toBe('');
    await pass();
    expect(sent()).toHaveLength(1);
  });

  it('another account held between the gate and the request: not sent, and offered again in the thread', async () => {
    agreed.add(`Bearer ${jwtOf('guest')}`);
    await open();
    fireEvent.change(field(), { target: { value: 'And on gold?' } });
    fireEvent.click(screen.getByTestId('send'));
    expect(sent()).toEqual([]);
    nowHeld('amina');
    for (let turn = 0; turn < 4; turn += 1) await pass();
    expect(sent()).toEqual([]);
    // Said in the thread, where it can be asked again, and by no toast.
    expect(getToasts()).toEqual([]);
    const again = screen.getAllByRole('button').find((node) => node.getAttribute('aria-label')?.includes('And on gold?'))!;

    // Held again, the guest sends it from there.
    nowHeld('guest');
    await act(async () => void fireEvent.click(again));
    await pass();
    expect(sent().map((call) => call.bearer)).toEqual([`Bearer ${jwtOf('guest')}`]);
  });

  it('"Log in" to another account: home, with the question in its composer, and the conversation is not read', async () => {
    agreed.add(`Bearer ${jwtOf('amina')}`);
    await open();
    await type('And on gold?');
    await click('terms-log-in');
    const before = calls.length;
    await act(async () => auth.login('amina@x.org', 'password'));
    for (let turn = 0; turn < 4; turn += 1) await pass();
    expect(route.get().path).toBe('/');
    expect(field().value).toBe('And on gold?');
    const after = calls.slice(before).map((call) => call.route);
    expect(after).not.toContain(READ);
    expect(after).not.toContain(SEND);
    expect(after).not.toContain(CREATE);
  });
});

describe('another account signs in over an open conversation (#583)', () => {
  const READ = `GET /api/v2/threads/${ID}`;
  const SEND = `POST /api/v2/threads/${ID}/chat`;
  const ANSWER = 'Zakat is a yearly alms.';
  /** The rail (as the drawer, always at its full width) beside the app's pages, as the address has them. The conversation stays under another page. */
  function App({ under = false }: { under?: boolean }) {
    const { path } = useSyncExternalStore(route.subscribe, route.get);
    return (
      <>
        <Sidebar drawer />
        <AccountChrome />
        {path === '/' ? <Home /> : (under || path !== '/about') && <Thread />}
      </>
    );
  }
  const settle = async () => {
    for (let turn = 0; turn < 4; turn += 1) await pass();
  };
  const messages = [
    { id: 'm1', role: 'user', content: ZAKAT },
    { id: 'm2', role: 'assistant', content: ANSWER },
  ];
  /** Read by the one it belongs to, and refused to anybody else. */
  const belongsTo = (owner: string, held = messages) => {
    replies[READ] = async () =>
      calls.at(-1)!.bearer === `Bearer ${jwtOf(owner)}`
        ? json({ thread_id: ID, thread_name: 'Zakat', messages: held })
        : json({ detail: 'Not found' }, 404);
  };
  const open = async (as: string, node = <App />) => {
    agreed.add(`Bearer ${jwtOf('guest')}`).add(`Bearer ${jwtOf('amina')}`);
    signedInGuest(as);
    await show(node, `/chat/${ID}`, { id: ID, q: ZAKAT });
  };
  const logIn = async () => {
    await act(async () => auth.login('amina@x.org', 'password'));
    await settle();
  };
  const row = () => screen.queryByRole('button', { name: ZAKAT });
  const asAmina = () =>
    calls.filter((call) => call.bearer === `Bearer ${jwtOf('amina')}` && call.route.includes(ID));
  const reads = () => calls.filter((call) => call.route === READ);

  it('a guest\u2019s: home, with no row for it, and nothing asked of it as the account', async () => {
    belongsTo('guest');
    await open('guest');
    expect(text()).toContain(ANSWER);
    expect(row()).not.toBeNull();
    await logIn();
    expect(auth).toMatchObject({ status: 'signedIn', isGuest: false });
    expect(route.get().path).toBe('/');
    expect(text()).not.toContain(ZAKAT);
    expect(asAmina()).toEqual([]);
    expect(calls.filter((call) => call.route === LIST).at(-1)!.bearer).toBe(`Bearer ${jwtOf('amina')}`);
    // No notice.
    expect(getToasts()).toEqual([]);
  });

  it('one home has just made, not read yet: the same', async () => {
    replies[READ] = () => new Promise(() => {});
    openedFor(ID, ZAKAT, holderOf(jwtOf('guest')));
    // The approval is the guest's, who is held as the page opens.
    setAccessTokenGetter(() => jwtOf('guest'));
    await open('guest');
    expect(leaving()).toBe(true);
    await logIn();
    expect(route.get().path).toBe('/');
    expect(asAmina()).toEqual([]);
  });

  it('under another page: that page stays, and home comes once the reader is back', async () => {
    belongsTo('guest');
    await open('guest', <App under />);
    await act(async () => route.go('/about'));
    await logIn();
    expect(route.get().path).toBe('/about');
    await act(async () => route.go({ pathname: '/chat/[id]', params: { id: ID, q: ZAKAT } }));
    await settle();
    expect(route.get().path).toBe('/');
    expect(asAmina()).toEqual([]);
  });

  it('the account\u2019s own, which the guest was refused: it stays, and loads', async () => {
    belongsTo('amina');
    await open('guest');
    expect(text()).not.toContain(ANSWER);
    expect(row()).toBeNull();
    await logIn();
    expect(route.get().path).toBe(`/chat/${ID}`);
    expect(text()).toContain(ANSWER);
    expect(row()).not.toBeNull();
  });

  it('a guest\u2019s address opened by the account: no row for it', async () => {
    belongsTo('guest');
    await open('amina');
    expect(row()).toBeNull();
  });

  it('the same account with a new token: it stays, and is not read again', async () => {
    belongsTo('amina');
    await open('amina');
    const minted = `h.${btoa(JSON.stringify({ sub: 'amina', iat: 2 }))}.s`;
    replies[TOKEN] = async () => json({ token: minted });
    const { handleUnauthorized } = await import('@/lib/api/auth-bridge');
    await act(async () => void (await handleUnauthorized()));
    await settle();
    expect(auth.session?.accessToken).toBe(minted);
    expect(route.get().path).toBe(`/chat/${ID}`);
    expect(text()).toContain(ANSWER);
    expect(reads()).toHaveLength(1);
  });

  it('the same account with a new session: it stays, read once for the new session', async () => {
    belongsTo('amina');
    await open('amina');
    replies[SIGN_IN] = async () => json({ token: 'amina-2', user: { id: 'amina' } });
    replies[TOKEN] = async () => json({ token: jwtOf('amina') });
    await logIn();
    expect(auth.session?.sessionToken).toBe('amina-2');
    expect(route.get().path).toBe(`/chat/${ID}`);
    expect(text()).toContain(ANSWER);
    // Every change of session empties the cache (`applySession`).
    expect(reads()).toHaveLength(2);
  });

  it('a log-out from an account\u2019s own: home, signed out, and not read again', async () => {
    belongsTo('amina');
    await open('amina');
    await click('logout-button');
    expect(auth.status).toBe('signedOut');
    expect(route.get().path).toBe('/');
    expect(text()).not.toContain(ZAKAT);
    expect(reads()).toHaveLength(1);
  });

  it('a session ended from elsewhere: the page asks for a log-in, and another account goes home', async () => {
    belongsTo('guest');
    await open('guest');
    await act(async () => void (await auth.logout()));
    await settle();
    expect(route.get().path).toBe(`/chat/${ID}`);
    expect(screen.queryByTestId('thread-signed-out')).not.toBeNull();
    expect(row()).toBeNull();
    await logIn();
    expect(route.get().path).toBe('/');
    expect(asAmina()).toEqual([]);
  });

  it.each(['is finished', 'breaks off'])(
    'while an answer is being written, which then %s: nothing goes out for it as the account',
    async (end) => {
      belongsTo('guest', []);
      let stream!: ReadableStreamDefaultController<Uint8Array>;
      const say = (event: object) => stream.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
      replies[SEND] = async () =>
        new Response(new ReadableStream({ start: (controller) => void (stream = controller) }), {
          headers: { 'content-type': 'text/event-stream' },
        });
      await open('guest');
      await settle();
      const sends = () => calls.filter((call) => call.route === SEND).map((call) => call.bearer);
      expect(sends()).toEqual([`Bearer ${jwtOf('guest')}`]);
      await act(async () => say({ type: 'text', content: ANSWER }));
      await pass(3_000);
      expect(text()).toContain(ANSWER);

      await logIn();
      expect(route.get().path).toBe('/');
      expect(text()).not.toContain(ANSWER);
      await act(async () => {
        if (end === 'breaks off') return stream.error(new TypeError('network'));
        say({ type: 'done', message_id: 'm2' });
        stream.close();
      });
      await pass(3_000);
      expect(route.get().path).toBe('/');
      expect(text()).not.toContain(ANSWER);
      expect(getToasts()).toEqual([]);
      expect(sends()).toHaveLength(1);
      expect(asAmina()).toEqual([]);
    },
  );
});
