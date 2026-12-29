import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * No test switch in the shipped app (#466, spec section 5). No environment
 * variable, build flag or code path in apps/frontend may make sign-in hand
 * out a made-up session, skip a provider or the nonce, simulate an answer or
 * turn sign-out into a no-op. Tests stub at the module boundary (`vi.mock`)
 * inside the runner, never through code compiled into the app.
 *
 * So every environment read in shipped source is a hit unless it is one of
 * the reads listed below, each of which decides only a URL or whether a
 * button is offered. Any name with MOCK in it is a hit wherever it appears.
 * PR #406's `EXPO_PUBLIC_MOCK_AUTH` is the shape this exists to catch.
 */

const ROOT = resolve(__dirname, '..');
// app.config.ts is read at build time, not shipped in the bundle, but what it
// reads decides what the binary contains, so it is held to the same list.
const SHIPPED = ['app', 'app.config.ts', 'components', 'constants', 'hooks', 'lib', 'plugins', 'src', 'vendor', 'index.ts'];

/** The only environment reads shipped code may make, file by file. */
const ALLOWED: Record<string, string[]> = {
  // The two service URLs (#317).
  'lib/api/config.ts': ['process.env.EXPO_PUBLIC_API_URL', 'process.env.EXPO_PUBLIC_AUTH_URL'],
  // The four provider ids: whether a button is offered, nothing else.
  'lib/auth/providers/config.ts': [
    'process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID',
    'process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID',
    'process.env.EXPO_PUBLIC_APPLE_SERVICES_ID',
    'process.env.EXPO_PUBLIC_APPLE_SIGN_IN',
  ],
  // The native build: the iOS URL scheme and the Sign in with Apple switch.
  'app.config.ts': [
    'process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID',
    'process.env.EXPO_PUBLIC_APPLE_SIGN_IN',
  ],
  // The native build too (#534): whether native crashes are reported and under which label, and the Sentry
  // project that takes the source maps and symbols.
  'plugins/crash-reporting/config.js': [
    'process.env.EXPO_PUBLIC_SENTRY_DSN_NATIVE',
    'process.env.EXPO_PUBLIC_ENVIRONMENT',
    'process.env.SENTRY_ORG',
    'process.env.SENTRY_PROJECT',
    'process.env.SENTRY_URL',
    'process.env.SENTRY_DSN_PROJECT',
  ],
  // The error screen shows the error's details in a development build only.
  'components/ErrorFallback.tsx': ['__DEV__'],
  // A development bundle lists the interface languages whose translations
  // are still drafts (#499): which languages the selector offers, nothing else.
  'lib/i18n/drafts.ts': ['__DEV__'],
  // Error reporting (#468; the phones, #534, read three of these): whether errors are reported and under which
  // labels. No value makes the app fail on purpose.
  'lib/sentry/config.ts': [
    'process.env.EXPO_PUBLIC_SENTRY_DSN',
    'process.env.EXPO_PUBLIC_SENTRY_DSN_NATIVE',
    'process.env.EXPO_PUBLIC_ENVIRONMENT',
    'process.env.EXPO_PUBLIC_RELEASE',
    '__DEV__',
  ],
};

/**
 * An environment read: `process.env.NAME` (a whole name, so prose such as
 * "each `process.env.EXPO_PUBLIC_*` access" is not one), a dynamic
 * `process.env[...]`, `import.meta.env`, `__DEV__`, or an app-config extra.
 */
const ENV_READ =
  /process\.env\.[A-Za-z_][A-Za-z0-9_]*\b(?!\*)|process\.env\s*\[|import\.meta\.env|\b__DEV__\b|\bexpoConfig\b|\bmanifest2?\s*\??\.\s*extra\b/g;
/** A name with MOCK in it, as an identifier or a variable name. */
const MOCK_NAME = /\b[A-Za-z0-9_]*MOCK[A-Za-z0-9_]*\b/g;

export interface Hit {
  file: string;
  line: number;
  text: string;
}

/** Every hit in one file's source; allowed reads are left out. */
export function scanSource(file: string, source: string): { hits: Hit[]; allowed: number } {
  const hits: Hit[] = [];
  let allowed = 0;
  const permitted = ALLOWED[file] ?? [];
  source.split('\n').forEach((lineText, index) => {
    for (const match of lineText.matchAll(ENV_READ)) {
      if (permitted.includes(match[0])) allowed += 1;
      else hits.push({ file, line: index + 1, text: match[0] });
    }
    for (const match of lineText.matchAll(MOCK_NAME)) {
      hits.push({ file, line: index + 1, text: match[0] });
    }
  });
  return { hits, allowed };
}

function shippedFiles(): string[] {
  const out: string[] = [];
  const walk = (path: string) => {
    if (statSync(path).isDirectory()) {
      for (const entry of readdirSync(path)) {
        if (entry === 'node_modules') continue;
        walk(join(path, entry));
      }
      return;
    }
    if (!/\.(ts|tsx|js|jsx|mjs|cjs)$/.test(path)) return;
    if (/\.test\.(ts|tsx|js|jsx|mjs)$/.test(path)) return;
    out.push(path);
  };
  for (const entry of SHIPPED) walk(join(ROOT, entry));
  return out;
}

describe('no test switch in the shipped app', () => {
  it('the shipped source makes no environment read beyond the listed ones, and names no MOCK', () => {
    const files = shippedFiles();
    let allowed = 0;
    const hits: Hit[] = [];
    for (const path of files) {
      const result = scanSource(relative(ROOT, path), readFileSync(path, 'utf8'));
      allowed += result.allowed;
      hits.push(...result.hits);
    }
    expect(hits).toEqual([]);
    // Not vacuous: the scan read the tree and found each listed read.
    expect(files.length).toBeGreaterThan(100);
    expect(files.map((path) => relative(ROOT, path))).toContain('lib/auth/context.tsx');
    expect(files.map((path) => relative(ROOT, path))).toContain('app.config.ts');
    expect(files.map((path) => relative(ROOT, path))).toContain('plugins/with-crash-reporting.js');
    expect(allowed).toBe(2 + 4 + 2 + 6 + 2 + 1 + 4 + 3);
  });
});

describe('the scan itself', () => {
  it("finds a planted test switch: #406's own line", () => {
    const planted = [
      'const mockMode = process.env.EXPO_PUBLIC_MOCK_AUTH;',
      "if (mockMode === 'true') return fakeSession();",
    ].join('\n');
    const { hits } = scanSource('lib/auth/nativeApple.ts', planted);
    expect(hits.map((hit) => hit.text)).toEqual([
      'process.env.EXPO_PUBLIC_MOCK_AUTH',
      'EXPO_PUBLIC_MOCK_AUTH',
    ]);
  });

  it.each([
    ['a dynamic read', "const v = process.env['EXPO_PUBLIC_X'];", 'process.env['],
    ['a NODE_ENV branch', "if (process.env.NODE_ENV === 'test') return session;", 'process.env.NODE_ENV'],
    ['a dev-only branch', 'if (__DEV__) return session;', '__DEV__'],
    ['an app-config extra', 'Constants.expoConfig?.extra?.skipNonce', 'expoConfig'],
    ['a Vite-style read', 'import.meta.env.MODE', 'import.meta.env'],
    ['a MOCK identifier alone', 'const USE_MOCK = true;', 'USE_MOCK'],
  ])('finds %s', (_label, line, text) => {
    expect(scanSource('lib/auth/context.tsx', line).hits.map((hit) => hit.text)).toEqual([text]);
  });

  it('an allowed read is allowed only in its own file', () => {
    const line = 'process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID';
    expect(scanSource('lib/auth/providers/config.ts', line)).toEqual({ hits: [], allowed: 1 });
    expect(scanSource('components/AuthSheet.tsx', line).hits).toHaveLength(1);
  });

  it.each([
    ['prose about a read', ' * Each `process.env.EXPO_PUBLIC_*` access is inlined'],
    ['a lower-case mock', '// a mockup of the card; mocked in tests'],
    ['a word ending in DEV', 'const SAFE_DEVICE = 1;'],
  ])('leaves a near miss alone: %s', (_label, line) => {
    expect(scanSource('lib/auth/context.tsx', line)).toEqual({ hits: [], allowed: 0 });
  });
});
