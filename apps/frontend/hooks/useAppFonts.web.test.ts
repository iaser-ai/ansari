// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';

import {
  ARABIC_TYPE,
  INTERFACE_TYPE_STYLE_ID,
  TAMIL_TYPE,
  scriptTypeFor,
  useAppFonts,
  type ScriptType,
} from './useAppFonts.web';
import { fonts } from '@/constants/colors';
import { i18n } from '@/lib/i18n';
import { KNOWN_CODES } from '@/lib/i18n/languages';
import { FACES, RANGES } from '../scripts/build-web-fonts.mjs';

/** The web's interface faces of other scripts (#499): present only while the interface needs them. */
afterEach(async () => {
  await i18n.changeLanguage('en');
  document.getElementById(INTERFACE_TYPE_STYLE_ID)?.remove();
});

const rules = () => document.getElementById(INTERFACE_TYPE_STYLE_ID)?.textContent ?? null;

/** The injected rules as [family, file, unicode-range] triples. */
const parsed = (text: string | null) =>
  [...(text ?? '').matchAll(/font-family: '([^']+)'; src: url\('\/fonts\/([^']+)\.woff2'\)[^}]*unicode-range: ([^;]+);/g)].map(
    (m) => [m[1], m[2], m[3]],
  );

const expected = (type: ScriptType) => Object.entries(type.faces).map(([family, file]) => [family, file, type.unicodeRange]);

async function switchTo(language: string) {
  await act(async () => {
    await i18n.changeLanguage(language);
  });
}

describe('useAppFonts on the web', () => {
  it('installs the rules inside changeLanguage itself, before any render: none is needed (#509 review, fix 5)', async () => {
    // No hook rendered: boot changes the language before the root layout's
    // gate opens, and the rules must already be there for the first paint.
    const change = i18n.changeLanguage('ar');
    expect(parsed(rules())).toEqual(expected(ARABIC_TYPE));
    await change;
    const back = i18n.changeLanguage('en');
    expect(rules()).toBeNull();
    await back;
  });

  it('is always ready, and adds no rule in English', () => {
    const { result } = renderHook(() => useAppFonts());
    expect(result.current).toBe(true);
    expect(rules()).toBeNull();
  });

  it.each(['ar', 'ur'])('in %s: one rule per interface face, each scoped to the Arabic script; removed on switching back', async (language) => {
    renderHook(() => useAppFonts());
    await switchTo(language);
    expect(parsed(rules())).toEqual(expected(ARABIC_TYPE));
    await switchTo('en');
    expect(rules()).toBeNull();
  });

  it('in Tamil: one rule per interface face, each scoped to the Tamil script; removed on switching back', async () => {
    renderHook(() => useAppFonts());
    await switchTo('ta');
    expect(parsed(rules())).toEqual(expected(TAMIL_TYPE));
    await switchTo('en');
    expect(rules()).toBeNull();
  });

  it('switching Arabic → Tamil → Urdu replaces the rules in one style element, never stacks them', async () => {
    renderHook(() => useAppFonts());
    await switchTo('ar');
    await switchTo('ta');
    expect(document.querySelectorAll(`#${INTERFACE_TYPE_STYLE_ID}`)).toHaveLength(1);
    expect(parsed(rules())).toEqual(expected(TAMIL_TYPE));
    await switchTo('ur');
    expect(document.querySelectorAll(`#${INTERFACE_TYPE_STYLE_ID}`)).toHaveLength(1);
    expect(parsed(rules())).toEqual(expected(ARABIC_TYPE));
  });

  it('only Arabic, Urdu and Tamil need faces of their own; the Latin languages add none', () => {
    const needing = KNOWN_CODES.filter((code) => scriptTypeFor(code) !== null);
    expect(needing).toEqual(['ar', 'ur', 'ta']);
  });

  it.each([ARABIC_TYPE, TAMIL_TYPE])('$script aliases exactly the interface roles, never an answer-only face or Amiri', (type) => {
    const interfaceFaces = new Set([fonts.body, fonts.bodyMedium, fonts.bodySemiBold, fonts.bodyBold, fonts.display, fonts.displayMedium, fonts.displayItalic]);
    expect(new Set(Object.keys(type.faces))).toEqual(interfaceFaces);
    for (const face of [fonts.prose, fonts.proseItalic, fonts.proseMedium, fonts.arabic]) {
      expect(Object.keys(type.faces)).not.toContain(face);
    }
  });

  it.each([ARABIC_TYPE, TAMIL_TYPE])("$script serves only files the generator cuts for its script, and its range is the generator's", (type) => {
    const built = new Map((FACES as [string, string, string][]).map(([name, , script]) => [name, script]));
    for (const file of Object.values(type.faces)) expect(built.get(file)).toBe(type.script);
    const css = (RANGES[type.script] as [number, number][])
      .map(([from, to]) => `U+${from.toString(16).toUpperCase().padStart(4, '0')}-${to.toString(16).toUpperCase().padStart(4, '0')}`)
      .join(', ');
    expect(type.unicodeRange).toBe(css);
  });
});
