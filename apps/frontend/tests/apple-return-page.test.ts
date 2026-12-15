import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { APPLE_WEB_REDIRECT_PATH } from '../lib/auth/apple-web';

/**
 * The web page at Sign in with Apple's return URL (#466). Apple JS is set
 * up with redirectURI = the page's origin + `/auth/apple`. In popup mode
 * Apple answers the opener, so nothing should load this address. If a
 * browser is ever sent here, its query could carry an authorization code. So
 * the web container answers this one path itself (`Caddyfile`), with a fixed
 * page that:
 * - reads nothing from its URL;
 * - stores, sends and loads nothing;
 * - only closes itself, or stays blank.
 * The architect's conditions, pinned here:
 * - the three headers;
 * - no access log;
 * - GET and HEAD only;
 * - exactly one spelling;
 * - a Sentry tripwire.
 * The spellings and methods were also checked against a real Caddy 2.11.9
 * (recorded in the PR): every variant and every other method gets exactly
 * what an unknown path gets.
 */

const ROOT = resolve(__dirname, '..');
const caddyfile = readFileSync(join(ROOT, 'Caddyfile'), 'utf8');

/** The `handle @appleReturn { … }` block. */
function appleBlock(): string {
  const start = caddyfile.indexOf('handle @appleReturn {');
  if (start < 0) throw new Error('no handle @appleReturn block in the Caddyfile');
  const end = caddyfile.indexOf('\n\t}', start);
  return caddyfile.slice(start, end);
}

/** The page body: the backtick string the block responds with. */
function pageBody(): string {
  const match = appleBlock().match(/respond `([^`]*)` 200/);
  if (!match?.[1]) throw new Error('no fixed page in the @appleReturn block');
  return match[1];
}

/** What the page must never do: read its URL, store, send or load anything. */
const FORBIDDEN = [
  /location\s*\.\s*(search|hash|href)/,
  /\bURLSearchParams\b/,
  /\buseLocalSearchParams\b/,
  /\bfetch\b/,
  /\bXMLHttpRequest\b/,
  /\bsendBeacon\b/,
  /\bWebSocket\b/,
  /\b(localStorage|sessionStorage|indexedDB)\b/,
  /document\s*\.\s*cookie/,
  /\bimport\b/,
  /\b(src|href|action)\s*=/i,
  /<(link|img|iframe|form|object|embed|base)\b/i,
];

export function pageProblems(body: string): string[] {
  const problems = FORBIDDEN.filter((pattern) => pattern.test(body)).map(String);
  const scripts = [...body.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
  if (scripts.length !== 1 || scripts[0] !== 'window.close()') {
    problems.push(`scripts other than window.close(): ${JSON.stringify(scripts)}`);
  }
  return problems;
}

describe('the /auth/apple answer (Caddyfile)', () => {
  it('matches exactly the path the web app gives Apple, on GET and HEAD only', () => {
    expect(APPLE_WEB_REDIRECT_PATH).toBe('/auth/apple');
    const matchers = caddyfile.split('\n').filter((line) => line.trim().startsWith('@appleReturn '));
    expect(matchers[0]?.trim()).toBe(
      '@appleReturn expression `{http.request.uri.path} == "/auth/apple" && {http.request.method} in ["GET", "HEAD"]`',
    );
    // Exact string equality is case-sensitive and takes no trailing slash:
    // /AUTH/APPLE and /auth/apple/ fall through to the app like any unknown
    // path. Outside comments, the matcher is the only line naming the path.
    const code = caddyfile.split('\n').filter((line) => !line.trim().startsWith('#'));
    expect(code.filter((line) => /auth\/apple/i.test(line))).toEqual(matchers);
  });

  it('carries no-store, no-referrer and noindex, as HTML', () => {
    const block = appleBlock();
    expect(block).toContain('header Cache-Control "no-store"');
    expect(block).toContain('header Referrer-Policy "no-referrer"');
    expect(block).toContain('header X-Robots-Tag "noindex"');
    expect(block).toContain('header Content-Type "text/html; charset=utf-8"');
  });

  it('the page reads nothing, stores, sends and loads nothing, and only closes itself', () => {
    expect(pageProblems(pageBody())).toEqual([]);
  });

  it('the site writes no access log, so no request URI or query is recorded', () => {
    expect(caddyfile).not.toMatch(/^\s*log\b/m);
  });

  it('no static file stands behind the path, so /auth/apple.html is an unknown path', () => {
    expect(existsSync(join(ROOT, 'public/auth'))).toBe(false);
    expect(readdirSync(join(ROOT, 'public')).filter((f) => /^auth/i.test(f))).toEqual([]);
  });

  it('the page check finds a planted problem, and passes the near miss', () => {
    const planted = '<script>fetch("/x?"+location.search);window.close()</script>';
    expect(pageProblems(planted).length).toBeGreaterThan(0);
    expect(pageProblems('<script>window.close();localStorage.x=1</script>').length).toBeGreaterThan(0);
    expect(pageProblems('<link rel="x" href="https://cdn"><script>window.close()</script>').length).toBeGreaterThan(0);
    expect(pageProblems('<p>window close</p><script>window.close()</script>')).toEqual([]);
  });
});

describe('error reporting on the web', () => {
  it('apps/frontend reports no page URLs: it has no Sentry (or other reporter) at all', () => {
    const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as Record<
      string,
      Record<string, string> | undefined
    >;
    const deps = Object.keys({ ...manifest.dependencies, ...manifest.devDependencies });
    const reporters = deps.filter((name) => /sentry|bugsnag|datadog|logrocket|posthog/i.test(name));
    expect(
      reporters,
      'apps/frontend now has an error reporter. Before it ships, make it strip the query ' +
        "from the /auth/apple route's page URL (Sign in with Apple's return URL, #466): " +
        'its query can carry an Apple authorization code.',
    ).toEqual([]);
  });
});
