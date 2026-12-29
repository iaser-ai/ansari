import { describe, expect, it } from 'vitest';

import { fonts, fontsFor } from './colors';

/** The interface roles by direction (#499, phase 8). */
const TODAY = {
  display: 'Literata_600SemiBold',
  displayMedium: 'Literata_500Medium',
  displayItalic: 'Literata_500Medium_Italic',
  prose: 'Literata_300Light',
  proseItalic: 'Literata_300Light_Italic',
  proseMedium: 'Literata_400Regular',
  proseSemiBold: 'Literata_500Medium',
  proseSemiBoldItalic: 'Literata_500Medium_Italic',
  mono: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
  arabic: 'Amiri_400Regular',
  body: 'Inter_400Regular',
  bodyMedium: 'Inter_500Medium',
  bodySemiBold: 'Inter_600SemiBold',
  bodyBold: 'Inter_700Bold',
};

describe('fonts', () => {
  it('left to right: exactly the map before #499 (and the web always takes it)', () => {
    expect(fontsFor(false)).toEqual(TODAY);
    expect(fonts).toEqual(TODAY);
  });

  it('right to left: the interface roles are Noto, and answers, Amiri and mono are unchanged', () => {
    const rtl = fontsFor(true);
    expect(rtl).toMatchObject({
      display: 'NotoNaskhArabic_600SemiBold',
      displayMedium: 'NotoNaskhArabic_500Medium',
      displayItalic: 'NotoNaskhArabic_500Medium',
      body: 'NotoSansArabic_400Regular',
      bodyMedium: 'NotoSansArabic_500Medium',
      bodySemiBold: 'NotoSansArabic_600SemiBold',
      bodyBold: 'NotoSansArabic_700Bold',
    });
    for (const role of ['prose', 'proseItalic', 'proseMedium', 'proseSemiBold', 'proseSemiBoldItalic', 'arabic', 'mono'] as const) {
      expect(rtl[role], role).toBe(TODAY[role]);
    }
  });

  it('every Noto face named on native is one the app registers (hooks/useAppFonts.ts)', async () => {
    const { readFileSync } = await import('node:fs');
    const source = readFileSync(new URL('../hooks/useAppFonts.ts', import.meta.url), 'utf8');
    const block = /const ARABIC_INTERFACE_FACES = I18nManager\.isRTL\s*\?\s*\{([^}]*)\}/.exec(source)?.[1] ?? '';
    expect(block).not.toBe('');
    for (const face of new Set(Object.values(fontsFor(true)).filter((f) => f.startsWith('Noto')))) {
      expect(block).toMatch(new RegExp(`\\b${face},`));
    }
  });
});
