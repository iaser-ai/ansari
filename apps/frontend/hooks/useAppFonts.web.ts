import { useEffect } from 'react';

import { useLanguage } from '@/lib/i18n';
import { directionOf } from '@/lib/i18n/languages';

/**
 * Ansari's type on the web: already the browser's problem.
 *
 * `public/index.html` declares every face as a real `@font-face` and
 * preloads the ones a first screen needs, so the browser is holding
 * them before it paints any text — which is both faster than the
 * runtime loader and the only way to be sure nothing is ever painted in
 * a substitute face.
 *
 * So the web is always ready, and nothing is withheld: the app renders
 * on the first frame it can rather than waiting on thirteen font files.
 * This module also keeps those thirteen TTFs — close to four megabytes
 * of unsubsetted desktop fonts — out of the web bundle entirely, which
 * is why the split is a platform *file* rather than a branch inside
 * one.
 *
 * **The Arabic interface faces (#499).** While the interface is right to
 * left, this adds `@font-face` rules that register Noto Sans Arabic and
 * Noto Naskh Arabic under the interface faces' OWN family names
 * (`Inter_400Regular`, …, `Literata_600SemiBold`), scoped by
 * `unicode-range` to the Arabic script. So no style changes anywhere:
 * Latin glyphs keep Inter and Literata, and the browser fetches a Noto file
 * only for Arabic glyphs, only while the rules exist. In an English
 * interface they do not exist, so nothing is fetched, even for an Arabic
 * thread title. The files are `public/fonts/Noto*.woff2`
 * (`scripts/build-web-fonts.mjs`).
 *
 * Native sets the Arabic interface differently, by role
 * (`constants/colors.ts`): there a family name is one file.
 */

/** The Arabic script's ranges, as CSS. Kept equal to `ARABIC_RANGES` in `scripts/build-web-fonts.mjs` (tested). */
export const ARABIC_UNICODE_RANGE =
  'U+0600-06FF, U+0750-077F, U+0870-089F, U+08A0-08FF, U+FB50-FDFF, U+FE70-FEFF, U+200C-200F';

/** Interface family name → the Noto file that sets its Arabic glyphs. */
export const ARABIC_FACES: Readonly<Record<string, string>> = {
  Inter_400Regular: 'NotoSansArabic_400Regular',
  Inter_500Medium: 'NotoSansArabic_500Medium',
  Inter_600SemiBold: 'NotoSansArabic_600SemiBold',
  Inter_700Bold: 'NotoSansArabic_700Bold',
  Literata_500Medium: 'NotoNaskhArabic_500Medium',
  // Noto Naskh has no italic: the display italic's Arabic is upright.
  Literata_500Medium_Italic: 'NotoNaskhArabic_500Medium',
  Literata_600SemiBold: 'NotoNaskhArabic_600SemiBold',
};

export const ARABIC_TYPE_STYLE_ID = 'ansari-arabic-type';

/** The injected stylesheet's text. */
export function arabicTypeRules(): string {
  return Object.entries(ARABIC_FACES)
    .map(
      ([family, file]) =>
        `@font-face { font-family: '${family}'; src: url('/fonts/${file}.woff2') format('woff2'); ` +
        `unicode-range: ${ARABIC_UNICODE_RANGE}; font-display: block; }`,
    )
    .join('\n');
}

/** Add or remove the Arabic interface rules for a language. */
export function applyArabicType(language: string): void {
  if (typeof document === 'undefined') return;
  const existing = document.getElementById(ARABIC_TYPE_STYLE_ID);
  if (directionOf(language) === 'rtl') {
    if (existing) return;
    const style = document.createElement('style');
    style.id = ARABIC_TYPE_STYLE_ID;
    style.textContent = arabicTypeRules();
    document.head.appendChild(style);
  } else {
    existing?.remove();
  }
}

export function useAppFonts(): boolean {
  const language = useLanguage();
  useEffect(() => applyArabicType(language), [language]);
  return true;
}
