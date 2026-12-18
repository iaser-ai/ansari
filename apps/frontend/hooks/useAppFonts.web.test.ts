// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';

import { ARABIC_FACES, ARABIC_TYPE_STYLE_ID, ARABIC_UNICODE_RANGE, useAppFonts } from './useAppFonts.web';
import { fonts } from '@/constants/colors';
import { i18n } from '@/lib/i18n';
import { ARABIC_RANGES, FACES } from '../scripts/build-web-fonts.mjs';

/** The web's Arabic interface faces (#499): present only while the interface is right to left. */
afterEach(async () => {
  await i18n.changeLanguage('en');
  document.getElementById(ARABIC_TYPE_STYLE_ID)?.remove();
});

const rules = () => document.getElementById(ARABIC_TYPE_STYLE_ID)?.textContent ?? null;

describe('useAppFonts on the web', () => {
  it('is always ready, and adds no rule in English', () => {
    const { result } = renderHook(() => useAppFonts());
    expect(result.current).toBe(true);
    expect(rules()).toBeNull();
  });

  it('in Arabic: one rule per interface face, each scoped to the Arabic script; removed on switching back', async () => {
    renderHook(() => useAppFonts());
    await act(async () => {
      await i18n.changeLanguage('ar');
    });
    const text = rules();
    expect(text).not.toBeNull();
    const faces = [...(text ?? '').matchAll(/font-family: '([^']+)'; src: url\('\/fonts\/([^']+)\.woff2'\)[^}]*unicode-range: ([^;]+);/g)];
    expect(faces.map((m) => [m[1], m[2]])).toEqual(Object.entries(ARABIC_FACES));
    for (const m of faces) expect(m[3]).toBe(ARABIC_UNICODE_RANGE);
    await act(async () => {
      await i18n.changeLanguage('en');
    });
    expect(rules()).toBeNull();
  });

  it('aliases exactly the interface roles, never an answer-only face or Amiri', () => {
    const interfaceFaces = new Set([fonts.body, fonts.bodyMedium, fonts.bodySemiBold, fonts.bodyBold, fonts.display, fonts.displayMedium, fonts.displayItalic]);
    expect(new Set(Object.keys(ARABIC_FACES))).toEqual(interfaceFaces);
    for (const face of [fonts.prose, fonts.proseItalic, fonts.proseMedium, fonts.arabic]) {
      expect(Object.keys(ARABIC_FACES)).not.toContain(face);
    }
  });

  it('serves only files the generator writes, and its range is the generator\'s', () => {
    const built = new Set((FACES as [string, string][]).map(([name]) => name));
    for (const file of Object.values(ARABIC_FACES)) expect(built.has(file)).toBe(true);
    const css = (ARABIC_RANGES as [number, number][])
      .map(([from, to]) => `U+${from.toString(16).toUpperCase().padStart(4, '0')}-${to.toString(16).toUpperCase().padStart(4, '0')}`)
      .join(', ');
    expect(ARABIC_UNICODE_RANGE).toBe(css);
  });
});
