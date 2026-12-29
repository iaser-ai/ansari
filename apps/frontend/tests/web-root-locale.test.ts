// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * The web root names its direction, never guesses it (#509 review, Mac
 * finding 3: the Urdu drawer at the left in Safari, Arabic right).
 *
 * react-native-web's `createElement` opens a locale context for an element
 * with `dir`, and its `LocaleProvider` then takes the direction from `lang`
 * when `lang` is present, ignoring `dir`: `isLocaleRTL(lang)` maximizes the
 * locale and checks the script against a fixed list. A browser whose ICU
 * maximizes `ur` to `ur-Aran-PK` (Nastaliq) gets left to right. So the app
 * root carries `dir` alone, and `<html lang>` names the language.
 */

const LAYOUT = readFileSync(resolve(__dirname, '..', 'app', '_layout.tsx'), 'utf8');

afterEach(() => vi.unstubAllGlobals());

describe("react-native-web's locale direction", () => {
  it('reads lang over dir, and a Nastaliq script code counts as left to right (the trap)', async () => {
    const RealLocale = Intl.Locale;
    class NastaliqLocale extends RealLocale {
      maximize() {
        return this.language === 'ur' ? new RealLocale('ur-Aran-PK') : super.maximize();
      }
    }
    vi.stubGlobal('Intl', { ...Intl, Locale: NastaliqLocale });
    // @ts-expect-error react-native-web ships no types for its internal modules; this one is read as is.
    const { getLocaleDirection } = (await import('react-native-web/dist/modules/useLocale')) as { getLocaleDirection: (locale: string) => string };
    expect(getLocaleDirection('ar')).toBe('rtl');
    expect(getLocaleDirection('ur')).toBe('ltr');
  });
});

describe('the app root (app/_layout.tsx)', () => {
  it("gives react-native-web `dir` and no `lang`", () => {
    const root = /const rootLocale =([^;]*);/.exec(LAYOUT)?.[1] ?? '';
    expect(root).toContain('dir: directionOf(language)');
    expect(root).not.toMatch(/\blang\b/);
  });

  it('FAILS on the near miss: the old root, with lang', () => {
    const old = "const rootLocale = Platform.OS === 'web' ? { dir: directionOf(language), lang: language } : null;";
    const root = /const rootLocale =([^;]*);/.exec(old)?.[1] ?? '';
    expect(root).toMatch(/\blang\b/);
  });
});
