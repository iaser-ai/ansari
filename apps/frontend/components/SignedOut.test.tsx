// @vitest-environment jsdom
import React, { useSyncExternalStore } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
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
  return {
    router: { push: route.go, replace: route.go, setParams: () => {}, canGoBack: () => false },
    usePathname: () => useRoute().path,
    useLocalSearchParams: () => useRoute().params,
    useGlobalSearchParams: () => useRoute().params,
    useFocusEffect: (effect: () => void) => useEffect(effect, [effect]),
    useIsFocused: () => true,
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
  BrassSendButton: ({ onPress }: { onPress: () => void }) => <button data-testid="send" onClick={onPress} />,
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
import { Sidebar } from '@/components/Sidebar';
import { AuthProvider, useAuth } from '@/lib/auth/context';
import { closeAuthSheet, useAuthSheet } from '@/lib/authSheet';
import { getToasts, removeToast } from '@/lib/toast';
import { setBaseUrl } from '@/vendor/api-client-react/custom-fetch';

type Call = { route: string; bearer: string | null };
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

async function server(url: string, init: RequestInit = {}): Promise<Response> {
  const name = `${init.method ?? 'GET'} ${new URL(url).pathname}`;
  calls.push({ route: name, bearer: new Headers(init.headers).get('authorization') });
  const reply = replies[name];
  if (reply) return reply();
  switch (name) {
    case SIGN_IN:
    case SIGN_UP:
      return json({ token: 'account', user: { id: 'account' } });
    case TOKEN:
      return json({ token: 'jwt' });
    case LIST:
      return json([]);
    default:
      return json({ detail: 'Not found' }, 404);
  }
}

let auth!: ReturnType<typeof useAuth>;
let sheet: ReturnType<typeof useAuthSheet> = null;
function Probe() {
  auth = useAuth();
  sheet = useAuthSheet();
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
        {node}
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
  localStorage.clear();
  vi.stubGlobal('fetch', server);
});

afterEach(() => {
  act(() => closeAuthSheet());
  cleanup();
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
      { route: `GET /api/v2/share/${ID}`, bearer: null },
      { route: `GET /api/v2/share/${ID}/documents`, bearer: null },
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

describe('a question asked at home, signed out', () => {
  const ask = async () => {
    fireEvent.change(field(), { target: { value: 'What is zakat?' } });
    fireEvent.click(screen.getByTestId('send'));
    await pass();
    await pass();
  };
  const CREATE = 'POST /api/v2/threads';
  const created = async () => json({ thread_id: ID });

  it('makes the guest first, then the conversation', async () => {
    replies[CREATE] = created;
    await show(<Home />);
    await ask();
    expect(routes()).toEqual([SIGN_UP, TOKEN, CREATE]);
    expect(calls.at(-1)!.bearer).toBe('Bearer jwt');
    await pass(1_000);
    expect(route.get()).toEqual({ path: `/chat/${ID}`, params: { id: ID, q: 'What is zakat?' } });
  });

  it('no guest: the notice, and "Try again" asks the same question', async () => {
    replies[SIGN_UP] = async () => json({ message: 'busy' }, 429);
    // No account was made, so the retry's sign-in to it is refused.
    replies[SIGN_IN] = async () => json({ message: 'Invalid email or password' }, 401);
    await show(<Home />);
    await ask();
    expect(routes()).toEqual([SIGN_UP]);
    const [notice] = getToasts();
    expect(notice?.message).toBe("Couldn't start that question");

    // The guest is made, and only the conversation fails.
    delete replies[SIGN_UP];
    replies[CREATE] = async () => json({ detail: 'down' }, 503);
    await act(async () => notice!.action!.onPress());
    await pass();
    expect(routes().filter((name) => name === SIGN_UP)).toHaveLength(2);
    expect(auth.isGuest).toBe(true);

    // The first notice's action still works, now that somebody is signed in.
    replies[CREATE] = created;
    await act(async () => notice!.action!.onPress());
    await pass(1_000);
    expect(routes().filter((name) => name === SIGN_UP)).toHaveLength(2);
    expect(route.get().path).toBe(`/chat/${ID}`);
  });
});
