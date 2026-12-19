// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { DIRECTIONS, type LanguageCode } from '@/lib/i18n/languages';

/**
 * The pre-paint script in `public/index.html` (#499): it sets `<html lang
 * dir>` from the saved language before the app's JavaScript runs. Its MAP
 * is a literal, so offering a language means updating it; this keeps it
 * equal to `locales/offered.json`, with each language's direction from
 * `lib/i18n/languages.ts`. And it is run here, in jsdom, against what
 * localStorage may hold.
 */

const ROOT = resolve(__dirname, '..');
const HTML = readFileSync(resolve(ROOT, 'public', 'index.html'), 'utf8');
const OFFERED = JSON.parse(readFileSync(resolve(ROOT, 'locales', 'offered.json'), 'utf8')) as Record<string, unknown>;

/** The inline script's source. */
function prepaintScript(html: string): string {
  const match = /<script id="ansari-language-prepaint">([\s\S]*?)<\/script>/.exec(html);
  if (!match) throw new Error('no pre-paint script in index.html');
  return match[1];
}

/** The script's MAP literal, parsed. */
function scriptMap(script: string): Record<string, string> {
  const match = /var MAP = (\{[^}]*\});/.exec(script);
  if (!match) throw new Error('no MAP literal in the pre-paint script');
  return JSON.parse(match[1].replace(/'/g, '"').replace(/([{,]\s*)([a-z]+):/g, '$1"$2":')) as Record<string, string>;
}

/** What MAP must be for an offered.json: each offered code with its direction. */
function expectedMap(offered: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(Object.keys(offered).map((code) => [code, DIRECTIONS[code as LanguageCode] ?? 'unknown']));
}

/** Problems between a script's MAP and an offered.json: empty is a pass. */
function mapProblems(script: string, offered: Record<string, unknown>): string[] {
  const map = scriptMap(script);
  const want = expectedMap(offered);
  const problems: string[] = [];
  for (const [code, dir] of Object.entries(want)) {
    if (!(code in map)) problems.push(`${code} is offered but not in the pre-paint MAP`);
    else if (map[code] !== dir) problems.push(`${code} is ${map[code]} in the pre-paint MAP, ${dir} in languages.ts`);
  }
  for (const code of Object.keys(map)) if (!(code in want)) problems.push(`${code} is in the pre-paint MAP but not offered`);
  return problems;
}

describe('the pre-paint MAP', () => {
  it('is the offered languages, each with its direction', () => {
    expect(mapProblems(prepaintScript(HTML), OFFERED)).toEqual([]);
    // Not vacuous: English is there.
    expect(scriptMap(prepaintScript(HTML))).toEqual({ en: 'ltr' });
  });

  it('FAILS when offered.json gains a code the script lacks, and when the script keeps one no longer offered', () => {
    const script = prepaintScript(HTML);
    expect(mapProblems(script, { en: {}, ar: { pending: [] } })).toEqual([
      'ar is offered but not in the pre-paint MAP',
    ]);
    const withArabic = script.replace("var MAP = { en: 'ltr' };", "var MAP = { en: 'ltr', ar: 'ltr' };");
    expect(mapProblems(withArabic, { en: {}, ar: { pending: [] } })).toEqual([
      'ar is ltr in the pre-paint MAP, rtl in languages.ts',
    ]);
    expect(mapProblems(withArabic, { en: {} })).toEqual(['ar is in the pre-paint MAP but not offered']);
  });

  it('runs before any other script in the page', () => {
    expect(HTML.indexOf('<script')).toBe(HTML.indexOf('<script id="ansari-language-prepaint">'));
  });
});

describe('the pre-paint script, run', () => {
  const root = document.documentElement;
  let languages: string[] = [];
  let language = '';

  beforeEach(() => {
    localStorage.clear();
    root.setAttribute('lang', 'en');
    root.removeAttribute('dir');
    languages = [];
    language = '';
    Object.defineProperty(navigator, 'languages', { configurable: true, get: () => languages });
    Object.defineProperty(navigator, 'language', { configurable: true, get: () => language });
  });
  afterEach(() => {
    localStorage.clear();
    root.removeAttribute('dir');
    root.setAttribute('lang', 'en');
  });

  const run = (script = prepaintScript(HTML)) => new Function(script)();
  /** The script as the offering commit for Arabic will have it. */
  const offeringArabic = () => prepaintScript(HTML).replace("var MAP = { en: 'ltr' };", "var MAP = { en: 'ltr', ar: 'rtl' };");

  it('a saved ar, once Arabic is offered: dir=rtl, lang=ar', () => {
    localStorage.setItem('ansari-language', 'ar');
    run(offeringArabic());
    expect(root.getAttribute('dir')).toBe('rtl');
    expect(root.getAttribute('lang')).toBe('ar');
  });

  it("the legacy apps' ac-language and the browser's languages, in the app's order", () => {
    localStorage.setItem('ac-language', 'ar');
    run(offeringArabic());
    expect(root.getAttribute('dir')).toBe('rtl');

    localStorage.clear();
    root.removeAttribute('dir');
    languages = ['ar-EG', 'en-GB'];
    run(offeringArabic());
    expect(root.getAttribute('lang')).toBe('ar');

    // The saved choice comes first.
    localStorage.setItem('ansari-language', 'en');
    run(offeringArabic());
    expect(root.getAttribute('dir')).toBe('ltr');
    expect(root.getAttribute('lang')).toBe('en');
  });

  it("no list of languages: the browser's one language, as device.web.ts reads it (#509 review)", () => {
    language = 'ar-SA';
    run(offeringArabic());
    expect(root.getAttribute('lang')).toBe('ar');
    expect(root.getAttribute('dir')).toBe('rtl');
  });

  it('a saved ar while Arabic is not offered (a draft): changes nothing', () => {
    localStorage.setItem('ansari-language', 'ar');
    run();
    expect(root.hasAttribute('dir')).toBe(false);
    expect(root.getAttribute('lang')).toBe('en');
  });

  it.each(['"><script>alert(1)</script>', 'xx', 'ar"', '<b>', '__proto__', 'constructor', 'hasOwnProperty', ''])(
    'an injected or unknown value %j changes nothing',
    (value) => {
      localStorage.setItem('ansari-language', value);
      localStorage.setItem('ac-language', value);
      run(offeringArabic());
      expect(root.hasAttribute('dir')).toBe(false);
      expect(root.getAttribute('lang')).toBe('en');
      expect(document.querySelectorAll('script, b')).toHaveLength(0);
    },
  );

  it('storage that throws: nothing, and no error escapes', () => {
    const original = Object.getOwnPropertyDescriptor(window, 'localStorage');
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get: () => {
        throw new Error('SecurityError');
      },
    });
    try {
      expect(() => run(offeringArabic())).not.toThrow();
      expect(root.hasAttribute('dir')).toBe(false);
    } finally {
      if (original) Object.defineProperty(window, 'localStorage', original);
    }
  });
});
