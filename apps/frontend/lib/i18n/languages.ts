/**
 * The interface languages (#499): which ones the app has a catalogue for,
 * which of those are offered to readers, and how a stored or reported
 * language code is read.
 *
 * A language is in `LANGUAGES` once its catalogue is registered in
 * `./index.ts` (a test keeps the two equal). It is OFFERED only when
 * `locales/offered.json` names it: that file is edited by the commit that
 * clears a language's review, never at run time. "Offered" means the
 * selector lists it and the device's language can select it.
 *
 * A build that shows drafts (`./drafts-rule.ts`: development and preview
 * builds, the staging web app, a localhost dev server) lists every language
 * that has a catalogue, so drafts can be checked before review. A device's
 * language still selects only an offered one.
 */
import offered from '@/locales/offered.json';

/** The standard codes of every language this work brings (spec, stages 2 and 3). */
export const KNOWN_CODES = ['en', 'ar', 'ur', 'ta', 'tr', 'bs', 'id', 'fr'] as const;
export type LanguageCode = (typeof KNOWN_CODES)[number];

export interface Language {
  code: LanguageCode;
  /** The language's own name for itself: what the selector shows. */
  endonym: string;
  dir: 'ltr' | 'rtl';
}

/** The direction of each language this work brings. */
export const DIRECTIONS: Record<LanguageCode, 'ltr' | 'rtl'> = {
  en: 'ltr',
  ar: 'rtl',
  ur: 'rtl',
  ta: 'ltr',
  tr: 'ltr',
  bs: 'ltr',
  id: 'ltr',
  fr: 'ltr',
};

/** Every language with a registered catalogue, in the selector's order. */
export const LANGUAGES: readonly Language[] = [
  { code: 'en', endonym: 'English', dir: DIRECTIONS.en },
  { code: 'ar', endonym: 'العربية', dir: DIRECTIONS.ar },
  { code: 'ur', endonym: 'اردو', dir: DIRECTIONS.ur },
  { code: 'ta', endonym: 'தமிழ்', dir: DIRECTIONS.ta },
  { code: 'tr', endonym: 'Türkçe', dir: DIRECTIONS.tr },
  { code: 'bs', endonym: 'Bosanski', dir: DIRECTIONS.bs },
  { code: 'id', endonym: 'Bahasa Indonesia', dir: DIRECTIONS.id },
  { code: 'fr', endonym: 'Français', dir: DIRECTIONS.fr },
];

/** A language's direction; left to right for a code this work does not bring. */
export function directionOf(code: string): 'ltr' | 'rtl' {
  return (KNOWN_CODES as readonly string[]).includes(code) ? DIRECTIONS[code as LanguageCode] : 'ltr';
}

/** The schema of `locales/offered.json`: English is `{}`, any other language carries the keys still pending review. */
export type OfferedFile = Record<string, { pending?: string[] }>;

const OFFERED: OfferedFile = offered;

/**
 * Codes the legacy apps stored, or devices report, mapped to the standard
 * code: the legacy apps' `tur` and `tml`, and Android's old `in` for
 * Indonesian.
 */
const ALIASES: Record<string, string> = { tur: 'tr', tml: 'ta', in: 'id' };

/**
 * A stored value or a device locale, as a language code: its language
 * subtag, lower-cased, through the aliases (`ar-EG` → `ar`, `tur` → `tr`,
 * `in-ID` → `id`). Anything that is not a language subtag gives null.
 */
export function normalizeCode(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const subtag = raw.trim().split(/[-_]/)[0]?.toLowerCase() ?? '';
  if (!/^[a-z]{2,3}$/.test(subtag)) return null;
  return ALIASES[subtag] ?? subtag;
}

/** Whether a code names a language with a catalogue. */
export function hasCatalogue(code: string): code is LanguageCode {
  return LANGUAGES.some((language) => language.code === code);
}

/** Whether a language is offered to readers: it has a catalogue and `offered.json` names it. */
export function isOffered(code: string): code is LanguageCode {
  return hasCatalogue(code) && Object.prototype.hasOwnProperty.call(OFFERED, code);
}

/** The offered languages, in the selector's order. */
export function offeredLanguages(): Language[] {
  return LANGUAGES.filter((language) => isOffered(language.code));
}

let draftsShown = false;

/** Set once at boot, from `readDraftSwitch()`. */
export function setDraftsShown(shown: boolean): void {
  draftsShown = shown;
}

/** The languages the selector lists: every catalogue in a build that shows drafts, else the offered ones. */
export function selectableLanguages(): Language[] {
  return draftsShown ? [...LANGUAGES] : offeredLanguages();
}

/**
 * Whether the sidebar shows its Language row: when there is a choice to
 * make, or in a build that shows drafts.
 */
export function languageRowShown(): boolean {
  return draftsShown || offeredLanguages().length > 1;
}
