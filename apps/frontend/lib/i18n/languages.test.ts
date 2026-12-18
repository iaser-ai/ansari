import { afterEach, describe, expect, it } from 'vitest';
import { i18n, resources } from './index';
import {
  DIRECTIONS,
  KNOWN_CODES,
  LANGUAGES,
  directionOf,
  isOffered,
  languageRowShown,
  normalizeCode,
  offeredLanguages,
  selectableLanguages,
  setDraftsShown,
} from './languages';

afterEach(() => setDraftsShown(false));

describe('normalizeCode', () => {
  it.each([
    ['tur', 'tr'],
    ['tml', 'ta'],
    ['in', 'id'],
    ['in-ID', 'id'],
    ['ar-EG', 'ar'],
    ['AR_sa', 'ar'],
    [' fr ', 'fr'],
    ['en', 'en'],
  ])('%s → %s', (raw, code) => {
    expect(normalizeCode(raw)).toBe(code);
  });

  it.each([null, undefined, '', '1', 'english', '<script>', '-'])('%s is not a language code', (raw) => {
    expect(normalizeCode(raw)).toBeNull();
  });
});

describe('the language table', () => {
  it('names exactly the catalogues registered with i18next, each a known code', () => {
    expect(LANGUAGES.map((language) => language.code).sort()).toEqual(Object.keys(resources).sort());
    for (const language of LANGUAGES) expect(KNOWN_CODES).toContain(language.code);
  });

  it('offers English, and English only while no review has cleared', () => {
    expect(isOffered('en')).toBe(true);
    expect(offeredLanguages().map((language) => language.code)).toEqual(['en']);
    expect(isOffered('ar')).toBe(false);
    expect(isOffered('constructor')).toBe(false);
  });

  it('hides the Language row in a build that shows no drafts, and lists every catalogue with drafts shown', () => {
    expect(languageRowShown()).toBe(false);
    setDraftsShown(true);
    expect(languageRowShown()).toBe(true);
    expect(selectableLanguages().map((language) => language.code)).toEqual(['en', 'ar']);
  });

  it("gives each language the direction i18next knows it by: Arabic and Urdu right to left", () => {
    for (const code of KNOWN_CODES) expect(DIRECTIONS[code], code).toBe(i18n.dir(code));
    expect(directionOf('ar')).toBe('rtl');
    expect(directionOf('ur')).toBe('rtl');
    expect(directionOf('xx')).toBe('ltr');
    for (const language of LANGUAGES) expect(language.dir).toBe(DIRECTIONS[language.code]);
  });
});
