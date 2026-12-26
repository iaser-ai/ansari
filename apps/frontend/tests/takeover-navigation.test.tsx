// @vitest-environment jsdom
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import path from 'node:path';
import React, { act, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { Platform } from 'react-native';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A navigation asked for just before a blocking screen takes the app's place
 * (#530), against the REAL expo-router: its queue and its state are above the
 * root layout, so they go on while the app is unmounted. Everywhere else in the
 * tests the router is a mock, which would hide that.
 *
 * expo-router ships CommonJS that expects Metro and a phone, so what it loads is
 * given here: react-native-web, its own `.web` files, and stand-ins for native
 * modules. If an expo-router upgrade breaks this set-up rather than a test, the
 * module it could not load is named in the error.
 */
vi.mock('expo-router', () => {
  type Load = (request: string, parent: { filename?: string } | undefined, main: boolean) => unknown;
  const require = createRequire(import.meta.url);
  const Module = require('node:module') as { _load: Load };
  const load = Module._load;
  /** Answers anything asked of it, with itself. */
  const anything: object = new Proxy(function () {}, {
    get: (_target, key) => (key === '__esModule' ? true : key === Symbol.toPrimitive ? () => '' : anything),
    apply: () => undefined,
  });
  const Children = ({ children }: { children?: React.ReactNode }) => children;
  const NATIVE =
    /^(react-native\/.*|(react-native-(screens|reanimated|gesture-handler|drawer-layout)|expo|expo-(modules-core|asset|font|symbols|image|glass-effect)|@expo\/(log-box|metro-runtime))(\/.*)?)$/;
  const given: Record<string, unknown> = {
    'expo/dom': { IS_DOM: false },
    'expo-constants': { __esModule: true, default: { expoConfig: { extra: { router: {} } } } },
    'expo-linking': { unwrapDevLaunchURL: (url: string) => url, addEventListener: () => ({ remove() {} }) },
    'react-native-safe-area-context': {
      SafeAreaProvider: Children,
      SafeAreaView: Children,
      SafeAreaInsetsContext: React.createContext({ top: 0, left: 0, right: 0, bottom: 0 }),
      useSafeAreaInsets: () => ({ top: 0, left: 0, right: 0, bottom: 0 }),
    },
  };
  Module._load = (request, parent, main) => {
    if (request.startsWith('.') && parent?.filename?.includes('expo-router')) {
      const web = `${path.resolve(path.dirname(parent.filename), request)}.web.js`;
      if (existsSync(web)) return load(web, parent, main);
    }
    if (request === 'react-native') return load(require.resolve('react-native-web'), parent, main);
    if (request in given) return given[request];
    return NATIVE.test(request) ? anything : load(request, parent, main);
  };
  Object.assign(globalThis, { __DEV__: true });
  // Left in place: expo-router loads some of its modules when it first draws.
  return { ...require('expo-router/build/exports'), ExpoRoot: require('expo-router/build/ExpoRoot').ExpoRoot };
});

const check = vi.hoisted(() => ({ verdict: 'ok' as 'ok' | 'maintenance' }));
vi.mock('@/lib/app-check/check', () => ({ askAppCheck: async () => check.verdict }));
// Vitest loads the plain file; a build picks one of the two. Here, the one for the platform a test runs as.
vi.mock('@/hooks/useAppCheck', async (original) => {
  const { Platform } = await import('react-native');
  const phone = await original<typeof import('@/hooks/useAppCheck')>();
  const web = await import('@/hooks/useAppCheck.web');
  return { ...phone, useAppCheck: () => (Platform.OS === 'web' ? web : phone).useAppCheck() };
});
vi.mock('@/components/BlockingScreen', () => ({ BlockingScreen: () => 'BLOCKED' }));
vi.mock('@/hooks/useSidebarDrawer', () => ({ settleSidebarDrawer: () => {} }));
vi.mock('@/lib/toast', () => ({ clearToasts: () => {} }));

import * as expoRouter from 'expo-router';
import { AppCheckGate, forgetKeptPage, RETURN_LIMIT_MS } from '@/components/AppCheckGate';
import { resetAppCheck, runAppCheck } from '@/lib/app-check/state';

const { ExpoRoot, Slot, router, useLocalSearchParams } = expoRouter as typeof expoRouter & {
  ExpoRoot: React.ComponentType<{ context: unknown; location: URL }>;
};

/** The questions a conversation has been opened with, which it would send. */
let opened: string[] = [];
function Chat() {
  const { q } = useLocalSearchParams<{ q: string }>();
  useEffect(() => void opened.push(q), [q]);
  return `CHAT ${q}`;
}
const Shared = () => `SHARED ${useLocalSearchParams<{ id: string }>().id}`;
/** As `AuthGate` does while the device's session is read: no navigator yet. */
let reading = false;
let layouts = 0;
const App = () => (reading ? 'READING' : <Slot />);
function Layout() {
  useEffect(() => void (layouts += 1), []);
  return (
    <AppCheckGate>
      <App />
    </AppCheckGate>
  );
}
let root: ReturnType<typeof createRoot>;
const box = () => document.getElementById('root')!;
async function start(address = '/', first = 'HOME') {
  window.history.replaceState(null, '', address);
  await mount(address);
  expect(box().textContent).toBe(first);
}
async function mount(address: string) {
  const files: Record<string, object> = {
    './_layout.tsx': { default: Layout },
    './index.tsx': { default: () => 'HOME' },
    './chat/[id].tsx': { default: Chat },
    './share/[id].tsx': { default: Shared },
    './share/[id]/[more].tsx': { default: () => 'NESTED' },
  };
  const context = Object.assign((id: string) => files[id], {
    keys: () => Object.keys(files),
    resolve: (id: string) => id,
    id: 'app',
  });
  root = createRoot(box());
  await act(async () => root.render(<ExpoRoot context={context} location={new URL(address, 'http://localhost')} />));
}
const push = () => router.push({ pathname: '/chat/[id]', params: { id: '1', q: 'zakat' } });
const answer = (verdict: 'ok' | 'maintenance') => {
  check.verdict = verdict;
  return runAppCheck();
};
const turn = () => new Promise((resolve) => setTimeout(resolve));

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  document.body.innerHTML = '<div id="root"></div>';
  opened = [];
  layouts = 0;
  reading = false;
  Platform.OS = 'web';
  // The gate itself asks when it mounts.
  check.verdict = 'ok';
});
afterEach(async () => {
  await act(async () => root.unmount());
  resetAppCheck();
  forgetKeptPage();
  vi.unstubAllGlobals();
});

const MOMENTS: [string, () => Promise<unknown>][] = [
  ['in the same moment', () => act(async () => { const taken = answer('maintenance'); push(); await taken; })],
  ['one turn before', () => act(async () => { push(); await turn(); await answer('maintenance'); })],
  ['under the screen', async () => { await act(() => answer('maintenance')); await act(async () => push()); }],
];

describe('a conversation opened around a takeover, on a phone', () => {
  beforeEach(() => {
    Platform.OS = 'ios';
  });

  it.each(MOMENTS)('%s: the app comes back at home, with nothing behind it', async (_label, moment) => {
    await start();
    await moment();
    await act(turn);
    expect(box().textContent).toBe('BLOCKED');
    await act(() => answer('ok'));
    await act(turn);
    expect(box().textContent).toBe('HOME');
    expect(router.canGoBack()).toBe(false);
    expect(opened).toEqual([]);
  });

  it('opened well before: the app comes back at home too', async () => {
    await start();
    await act(async () => push());
    expect(box().textContent).toBe('CHAT zakat');
    await act(() => answer('maintenance'));
    await act(turn);
    await act(() => answer('ok'));
    expect(box().textContent).toBe('HOME');
    expect(opened).toEqual(['zakat']);
    // The providers, and with them the session, were never remounted.
    expect(layouts).toBe(1);
  });

  // A phone opens the app on such an address through its own scheme.
  it.each([
    ['on show', false, 'CHAT zakat'],
    ['not drawn yet, while the session is read', true, 'READING'],
  ])('the app was started on it, %s: the app comes back at home', async (_label, early, first) => {
    reading = early;
    await start('/chat/1?q=zakat', first);
    await act(() => answer('maintenance'));
    await act(turn);
    expect(box().textContent).toBe('BLOCKED');
    opened = [];
    reading = false;
    await act(() => answer('ok'));
    await act(turn);
    expect(box().textContent).toBe('HOME');
    expect(router.canGoBack()).toBe(false);
    expect(opened).toEqual([]);
    // A page that had been drawn is left by the router itself.
    if (!early) expect(layouts).toBe(1);
  });

  it('after it: opens as ever', async () => {
    await start();
    await act(() => answer('maintenance'));
    await act(() => answer('ok'));
    await act(async () => push());
    expect(box().textContent).toBe('CHAT zakat');
  });
});

describe('a conversation on the web (#419)', () => {
  const address = () => window.location.pathname + window.location.search;
  /** Longer than the router waits for the browser to go back. */
  const settled = () => new Promise((resolve) => setTimeout(resolve, 150));
  const block = async () => {
    await act(() => answer('maintenance'));
    await act(settled);
    // What the router does in an act is drawn when that act ends, and the gate answers it after that.
    await act(settled);
    expect(box().textContent).toBe('BLOCKED');
  };
  const clear = async () => {
    reading = false;
    await act(() => answer('ok'));
    await act(settled);
  };

  it.each([
    ['shared, on show', '/share/abc', false, 'SHARED abc', 1],
    // The router's own way home mounts the root layout anew here, as for any page (above).
    ['shared, not drawn yet', '/share/abc', true, 'SHARED abc', 2],
    ['the reader\'s own, on show', '/chat/1', false, 'CHAT undefined', 1],
    ['the reader\'s own, not drawn yet', '/chat/1', true, 'CHAT undefined', 2],
  ])('%s: its address stays in the bar under the screen, and it comes back', async (_label, at, early, shown, mounted) => {
    reading = early;
    await start(at, early ? 'READING' : shown);
    await block();
    expect(address()).toBe(at);
    await clear();
    expect(box().textContent).toBe(shown);
    expect(address()).toBe(at);
    expect(router.canGoBack()).toBe(false);
    expect(layouts).toBe(mounted);
  });

  it.each([
    ['on show', false],
    ['not drawn yet', true],
  ])('a question in the address, %s, is taken out of it and never asked again', async (_label, early) => {
    reading = early;
    await start('/chat/1?q=zakat', early ? 'READING' : 'CHAT zakat');
    opened = [];
    await block();
    expect(address()).toBe('/chat/1');
    await clear();
    expect(box().textContent).toBe('CHAT undefined');
    expect(address()).toBe('/chat/1');
    expect(opened).toEqual([undefined]);
  });

  it('opened from home: the same, and Back still leads home', async () => {
    // What the browser had before the app, so that leaving it can be told from going home.
    window.history.replaceState(null, '', '/share/before-the-app');
    window.history.pushState(null, '', '/');
    await start();
    await act(async () => push());
    await act(settled);
    expect(address()).toBe('/chat/1?q=zakat');
    const entries = window.history.length;
    opened = [];
    await block();
    expect(address()).toBe('/chat/1');
    await clear();
    expect(box().textContent).toBe('CHAT undefined');
    expect(address()).toBe('/chat/1');
    expect(opened).toEqual([undefined]);
    // Back leads home, as it did before the takeover, and not out of the app.
    expect(window.history.length).toBe(entries);
    await act(async () => window.history.back());
    await act(settled);
    expect(box().textContent).toBe('HOME');
    expect(address()).toBe('/');
  });

  it.each(['/share/abc', '/chat/1'])('%s: reloaded under the screen, where the browser entry is the router\'s home', async (at) => {
    await start(at, at === '/chat/1' ? 'CHAT undefined' : 'SHARED abc');
    await block();
    const left = window.history.state;
    expect(left).toHaveProperty('id');
    // What a reload does: everything in memory goes, the browser's entry stays.
    await act(async () => root.unmount());
    resetAppCheck();
    forgetKeptPage();
    window.history.replaceState(left, '', at);
    await mount(at);
    await act(settled);
    await act(settled);
    expect(box().textContent).toBe('BLOCKED');
    expect(address()).toBe(at);
    await clear();
    expect(box().textContent).toBe(at === '/chat/1' ? 'CHAT undefined' : 'SHARED abc');
    expect(address()).toBe(at);
  });

  it('a navigation carried out under the screen changes neither the address nor where it comes back', async () => {
    await start('/share/abc', 'SHARED abc');
    await block();
    await act(async () => push());
    await act(settled);
    await act(settled);
    expect(address()).toBe('/share/abc');
    await clear();
    expect(box().textContent).toBe('SHARED abc');
    expect(opened).toEqual([]);
  });

  it('does not come back after a second takeover, on home', async () => {
    await start('/share/abc', 'SHARED abc');
    await block();
    await clear();
    await act(async () => router.replace('/'));
    await act(settled);
    await block();
    expect(address()).toBe('/');
    await clear();
    expect(box().textContent).toBe('HOME');
    expect(address()).toBe('/');
  });

  describe('home on the way back', () => {
    const paper = () => document.querySelector('[data-testid="returning"]') !== null;
    /** What a reader could see at each change of the page: `true` where home is in it with no paper over it. */
    const watch = () => {
      const bare: boolean[] = [];
      const observer = new MutationObserver(() => bare.push(box().textContent === 'HOME' && !paper()));
      observer.observe(box(), { childList: true, subtree: true, characterData: true });
      return bare;
    };

    it.each(['/share/abc', '/chat/1'])('%s: is under paper until the conversation is there', async (at) => {
      await start(at, at === '/chat/1' ? 'CHAT undefined' : 'SHARED abc');
      await block();
      expect(paper()).toBe(false);
      const bare = watch();
      await clear();
      expect(bare.length).toBeGreaterThan(0);
      expect(bare).not.toContain(true);
      expect(address()).toBe(at);
      expect(paper()).toBe(false);
    });

    it('from a page that comes back at home: no paper, and home at once', async () => {
      await start();
      await block();
      const bare = watch();
      await clear();
      expect(bare).toContain(true);
      expect(paper()).toBe(false);
    });

    it('going home straight after the return finds no paper there', async () => {
      await start('/share/abc', 'SHARED abc');
      await block();
      await clear();
      await act(async () => router.replace('/'));
      expect(box().textContent).toBe('HOME');
      expect(paper()).toBe(false);
    });

    it('the paper goes even if the router never gets there', async () => {
      await start('/share/abc', 'SHARED abc');
      await block();
      const stuck = vi.spyOn(router, 'replace').mockImplementation(() => {});
      await act(() => answer('ok'));
      expect(paper()).toBe(true);
      await act(() => new Promise((resolve) => setTimeout(resolve, RETURN_LIMIT_MS + 50)));
      expect(paper()).toBe(false);
      expect(box().textContent).toBe('HOME');
      stuck.mockRestore();
    });
  });

  it('only that exact address does: one below it goes home', async () => {
    await start('/share/abc/more', 'NESTED');
    await block();
    expect(address()).toBe('/');
    await clear();
    expect(box().textContent).toBe('HOME');
  });
});
