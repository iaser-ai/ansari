import { useEffect } from 'react';

import { i18n, useLanguage } from '@/lib/i18n';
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
 * **The interface faces of other scripts (#499).** While the interface is
 * right to left (Arabic, Urdu), this adds `@font-face` rules that register
 * Noto Sans Arabic and Noto Naskh Arabic under the interface faces' OWN
 * family names (`Inter_400Regular`, …, `Literata_600SemiBold`), scoped by
 * `unicode-range` to the Arabic script. While it is Tamil, the same is done
 * with Noto Sans Tamil, scoped to the Tamil script (Noto has no Tamil serif
 * the app uses, so the display roles take the sans at the same weight). So
 * no style changes anywhere: Latin glyphs keep Inter and Literata, and the
 * browser fetches a Noto file only for that script's glyphs, only while the
 * rules exist. In an English interface they do not exist, so nothing is
 * fetched, even for an Arabic thread title. The files are
 * `public/fonts/Noto*.woff2` (`scripts/build-web-fonts.mjs`).
 *
 * Native sets the Arabic interface differently, by role
 * (`constants/colors.ts`): there a family name is one file. Native Tamil
 * takes the system's Tamil face by per-glyph fallback.
 */

/** A script's interface faces: the ranges they set, and interface family name → Noto file. */
export interface ScriptType {
  script: 'arabic' | 'tamil';
  unicodeRange: string;
  faces: Readonly<Record<string, string>>;
}

/** The Arabic script's ranges, as CSS. Kept equal to `RANGES.arabic` in `scripts/build-web-fonts.mjs` (tested). */
export const ARABIC_UNICODE_RANGE =
  'U+0600-06FF, U+0750-077F, U+0870-089F, U+08A0-08FF, U+FB50-FDFF, U+FE70-FEFF, U+200C-200F';

/** The Tamil script's ranges, as CSS. Kept equal to `RANGES.tamil` in `scripts/build-web-fonts.mjs` (tested). */
export const TAMIL_UNICODE_RANGE = 'U+0B80-0BFF, U+200C-200D';

export const ARABIC_TYPE: ScriptType = {
  script: 'arabic',
  unicodeRange: ARABIC_UNICODE_RANGE,
  faces: {
    Inter_400Regular: 'NotoSansArabic_400Regular',
    Inter_500Medium: 'NotoSansArabic_500Medium',
    Inter_600SemiBold: 'NotoSansArabic_600SemiBold',
    Inter_700Bold: 'NotoSansArabic_700Bold',
    Literata_500Medium: 'NotoNaskhArabic_500Medium',
    // Noto Naskh has no italic: the display italic's Arabic is upright.
    Literata_500Medium_Italic: 'NotoNaskhArabic_500Medium',
    Literata_600SemiBold: 'NotoNaskhArabic_600SemiBold',
  },
};

export const TAMIL_TYPE: ScriptType = {
  script: 'tamil',
  unicodeRange: TAMIL_UNICODE_RANGE,
  faces: {
    Inter_400Regular: 'NotoSansTamil_400Regular',
    Inter_500Medium: 'NotoSansTamil_500Medium',
    Inter_600SemiBold: 'NotoSansTamil_600SemiBold',
    Inter_700Bold: 'NotoSansTamil_700Bold',
    Literata_500Medium: 'NotoSansTamil_500Medium',
    // Tamil has no italic: the display italic's Tamil is upright.
    Literata_500Medium_Italic: 'NotoSansTamil_500Medium',
    Literata_600SemiBold: 'NotoSansTamil_600SemiBold',
  },
};

/** The script faces an interface language needs on the web: Arabic's for right to left, Tamil's for Tamil, else none. */
export function scriptTypeFor(language: string): ScriptType | null {
  if (directionOf(language) === 'rtl') return ARABIC_TYPE;
  if (language === 'ta') return TAMIL_TYPE;
  return null;
}

export const INTERFACE_TYPE_STYLE_ID = 'ansari-interface-type';

/** The injected stylesheet's text for one script. */
export function scriptTypeRules(type: ScriptType): string {
  return Object.entries(type.faces)
    .map(
      ([family, file]) =>
        `@font-face { font-family: '${family}'; src: url('/fonts/${file}.woff2') format('woff2'); ` +
        `unicode-range: ${type.unicodeRange}; font-display: block; }`,
    )
    .join('\n');
}

/** Add, replace or remove the interface's script rules for a language. */
export function applyScriptType(language: string): void {
  if (typeof document === 'undefined') return;
  const existing = document.getElementById(INTERFACE_TYPE_STYLE_ID);
  const type = scriptTypeFor(language);
  if (!type) {
    existing?.remove();
    return;
  }
  const text = scriptTypeRules(type);
  if (existing) {
    if (existing.textContent !== text) existing.textContent = text;
    return;
  }
  const style = document.createElement('style');
  style.id = INTERFACE_TYPE_STYLE_ID;
  style.textContent = text;
  document.head.appendChild(style);
}

/**
 * The rules follow the language from i18next's own `languageChanged`
 * event, which fires synchronously inside `changeLanguage`. Boot changes the
 * language before the root layout's gate opens, and a live switch fires it
 * before React re-renders, so the rules are in the page before any text of
 * that script is drawn (`font-display: block` then holds the text back
 * until the face arrives, rather than painting a fallback and swapping).
 * Installed when this module loads, which the root layout does at start.
 */
i18n.on('languageChanged', applyScriptType);
applyScriptType(i18n.language);

export function useAppFonts(): boolean {
  const language = useLanguage();
  // A backstop only: the listener above has already applied it.
  useEffect(() => applyScriptType(language), [language]);
  return true;
}
