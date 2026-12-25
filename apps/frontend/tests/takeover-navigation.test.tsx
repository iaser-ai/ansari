// @vitest-environment jsdom
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import path from 'node:path';
import React, { act, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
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
vi.mock('@/components/BlockingScreen', () => ({ BlockingScreen: () => 'BLOCKED' }));
vi.mock('@/hooks/useSidebarDrawer', () => ({ settleSidebarDrawer: () => {} }));
vi.mock('@/lib/toast', () => ({ clearToasts: () => {} }));

import * as expoRouter from 'expo-router';
import { AppCheckGate } from '@/components/AppCheckGate';
import { resetAppCheck, runAppCheck } from '@/lib/app-check/state';

const { ExpoRoot, Slot, router, useLocalSearchParams } = expoRouter as typeof expoRouter & {
  ExpoRoot: React.ComponentType<{ context: unknown }>;
};

/** The questions a conversation has been opened with, which it would send. */
let opened: string[] = [];
function Chat() {
  const { q } = useLocalSearchParams<{ q: string }>();
  useEffect(() => void opened.push(q), [q]);
  return `CHAT ${q}`;
}
function Layout() {
  return (
    <AppCheckGate>
      <Slot />
    </AppCheckGate>
  );
}
let root: ReturnType<typeof createRoot>;
const box = () => document.getElementById('root')!;
async function start() {
  const files: Record<string, object> = {
    './_layout.tsx': { default: Layout },
    './index.tsx': { default: () => 'HOME' },
    './chat/[id].tsx': { default: Chat },
  };
  const context = Object.assign((id: string) => files[id], {
    keys: () => Object.keys(files),
    resolve: (id: string) => id,
    id: 'app',
  });
  root = createRoot(box());
  await act(async () => root.render(<ExpoRoot context={context} />));
  expect(box().textContent).toBe('HOME');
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
  window.history.replaceState(null, '', '/');
  opened = [];
});
afterEach(async () => {
  await act(async () => root.unmount());
  resetAppCheck();
  vi.unstubAllGlobals();
});

const MOMENTS: [string, () => Promise<unknown>][] = [
  ['in the same moment', () => act(async () => { const taken = answer('maintenance'); push(); await taken; })],
  ['one turn before', () => act(async () => { push(); await turn(); await answer('maintenance'); })],
  ['under the screen', async () => { await act(() => answer('maintenance')); await act(async () => push()); }],
];

describe('a conversation opened around a takeover', () => {
  it.each(MOMENTS)('%s: the app comes back at home, with nothing behind it', async (_label, moment) => {
    await start();
    await moment();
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
    await act(() => answer('ok'));
    expect(box().textContent).toBe('HOME');
    expect(opened).toEqual(['zakat']);
  });

  it('after it: opens as ever', async () => {
    await start();
    await act(() => answer('maintenance'));
    await act(() => answer('ok'));
    await act(async () => push());
    expect(box().textContent).toBe('CHAT zakat');
  });
});
