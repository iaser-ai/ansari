import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { checkCatalogues, languageKeys, placeholders, readLanguage } from '../scripts/i18n-catalogue-lib.mjs';
import { KNOWN_CODES, LANGUAGES } from '../lib/i18n/languages';

/**
 * The catalogue test (#499): every catalogue parses; an offered language
 * has its baseline complete and free of drafts, and every later English
 * key it lacks or holds as a draft is in its review list; every
 * provenance names a key and a legacy entry still equals the value it
 * records; placeholders match English. The rules live in
 * `scripts/i18n-catalogue-lib.mjs`, shared with the review-list generator
 * and the legacy import.
 *
 * The legacy JSON is never read here (no checks on `legacy/*`): the import
 * script records each copied value in the provenance, and this pins the
 * catalogue to it.
 */

const LOCALES = resolve(__dirname, '..', 'locales');
const TABLE = LANGUAGES.map((language) => language.code);

describe('the real catalogues', () => {
  it('pass every rule', () => {
    const { problems, checked } = checkCatalogues({ localesDir: LOCALES, languages: TABLE });
    expect(problems).toEqual([]);
    // Not vacuous: the English catalogue was read.
    expect(checked.englishKeys).toBeGreaterThan(250);
    // …and every other language's catalogue, every key of it.
    expect(checked.languages).toEqual(TABLE.filter((code) => code !== 'en').sort());
    expect(checked.entries).toBeGreaterThan(checked.englishKeys);
  });

  const english = readLanguage(LOCALES, 'en').messages as Record<string, string>;
  const others = TABLE.filter((code) => code !== 'en');

  it.each(others)('%s is complete: every English key, in its own plural forms, has text', (lang) => {
    const messages = readLanguage(LOCALES, lang).messages as Record<string, string>;
    const keys = languageKeys(english, lang) as string[];
    expect(keys.length).toBeGreaterThan(250);
    expect(keys.filter((key) => typeof messages[key] !== 'string' || messages[key].trim() === '')).toEqual([]);
  });

  it.each(others)('%s is not offered, and cannot be while it holds drafts', (lang) => {
    const offered = JSON.parse(readFileSync(join(LOCALES, 'offered.json'), 'utf8')) as Record<string, unknown>;
    expect(Object.keys(offered)).toEqual(['en']);
    // Offer it in a copy of the real tree: every draft fails, listed for review or not.
    const copy = mkdtempSync(join(tmpdir(), `ansari-i18n-offer-${lang}-`));
    try {
      cpSync(LOCALES, copy, { recursive: true });
      const provenance = JSON.parse(readFileSync(join(copy, lang, '_provenance.json'), 'utf8')) as Record<string, { source: string }>;
      const drafts = Object.keys(provenance).filter((key) => provenance[key].source === 'draft');
      expect(drafts.length).toBeGreaterThan(0);
      // With every English key as the baseline the offering commit would need.
      writeFileSync(join(copy, 'offered.json'), JSON.stringify({ en: {}, [lang]: { baseline: Object.keys(english).sort() } }));
      const { problems } = checkCatalogues({ localesDir: copy, languages: TABLE });
      expect(problems.length).toBeGreaterThan(0);
      expect(problems.every((problem) => problem.startsWith(`${lang}: offered, but `))).toBe(true);
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  });
});

// --- Fixtures -------------------------------------------------------------

let root: string | null = null;
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = null;
});

type Tree = Record<string, unknown>;

/** A `locales/` tree in a temporary directory: path → JSON (or text for `.md`). */
function fixture(tree: Tree): string {
  root = mkdtempSync(join(tmpdir(), 'ansari-i18n-catalogue-'));
  for (const [path, content] of Object.entries(tree)) {
    const full = join(root, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, typeof content === 'string' ? content : JSON.stringify(content));
  }
  return root;
}

const EN = {
  'en/common.json': { cancel: 'Cancel', hello: 'Hello {{name}}', terms: 'Read <0>the terms</0>' },
  'en/chat.json': { n_sources_one: '{{count}} source', n_sources_other: '{{count}} sources' },
};
const FR_MESSAGES = {
  'fr/common.json': { cancel: 'Annuler', hello: 'Bonjour {{name}}', terms: 'Lire <0>les conditions</0>' },
  // French has three forms: `many` is for millions (« 1 000 000 de sources »).
  'fr/chat.json': { n_sources_one: 'une source', n_sources_many: '{{count}} de sources', n_sources_other: '{{count}} sources' },
};
const FR_PROVENANCE: Record<string, unknown> = {
  'common:cancel': { source: 'legacy', ref: 'common.cancel', value: 'Annuler' },
  'common:hello': { source: 'reviewed' },
  'common:terms': { source: 'reviewed' },
  'chat:n_sources_one': { source: 'reviewed' },
  'chat:n_sources_many': { source: 'reviewed' },
  'chat:n_sources_other': { source: 'reviewed' },
};
const BASELINE = ['chat:n_sources_one', 'chat:n_sources_other', 'common:cancel', 'common:hello', 'common:terms'];
const LANGS = ['en', 'fr'];

function check(tree: Tree, languages = LANGS) {
  return checkCatalogues({ localesDir: fixture(tree), languages }).problems;
}

const good = (overrides: Tree = {}): Tree => ({
  ...EN,
  ...FR_MESSAGES,
  'fr/_provenance.json': FR_PROVENANCE,
  'offered.json': { en: {}, fr: { baseline: BASELINE } },
  ...overrides,
});

describe('the catalogue rules, on fixtures', () => {
  it('a complete, reviewed, offered language passes (plural forms by their own rules)', () => {
    expect(check(good())).toEqual([]);
  });

  it('an unoffered language may hold drafts and miss keys', () => {
    expect(
      check(
        good({
          'fr/_provenance.json': { ...FR_PROVENANCE, 'common:hello': { source: 'draft' } },
          'fr/common.json': { cancel: 'Annuler', hello: 'Bonjour {{name}}' },
          'offered.json': { en: {} },
        }),
      ),
    ).toEqual([]);
  });

  it('FAILS: a draft key in an offered language', () => {
    expect(check(good({ 'fr/_provenance.json': { ...FR_PROVENANCE, 'common:hello': { source: 'draft' } } }))).toEqual([
      'fr: offered, but common:hello is a draft and in its baseline',
    ]);
  });

  it("FAILS: a plural lacking one of the language's own forms, or carrying a form it does not use", () => {
    expect(
      check(good({ 'fr/chat.json': { n_sources_one: 'une source', n_sources_other: '{{count}} sources' } })),
    ).toEqual(['fr: chat:n_sources lacks the plural forms many']);
    expect(
      check(
        good({
          'fr/chat.json': { ...FR_MESSAGES['fr/chat.json'], n_sources_two: 'deux sources' },
          'fr/_provenance.json': { ...FR_PROVENANCE, 'chat:n_sources_two': { source: 'reviewed' } },
        }),
      ),
    ).toEqual(['fr: chat:n_sources has plural forms fr does not use: two']);
  });

  it('FAILS: a placeholder mismatch', () => {
    expect(
      check(good({ 'fr/common.json': { cancel: 'Annuler', hello: 'Bonjour {{nom}}', terms: 'Lire <0>les conditions</0>' } })),
    ).toEqual(['fr: common:hello has placeholders {{nom}}, English has {{name}}']);
  });

  it('FAILS: a lost <0> tag', () => {
    expect(check(good({ 'fr/common.json': { cancel: 'Annuler', hello: 'Bonjour {{name}}', terms: 'Lire les conditions' } }))).toEqual([
      'fr: common:terms has placeholders (none), English has </0> <0>',
    ]);
  });

  it('FAILS: an offered language missing a later English key that is not in its review list', () => {
    const problems = check(good({ 'en/common.json': { ...EN['en/common.json'], later: 'Later' } }));
    expect(problems).toEqual(['fr: offered, and common:later is missing but not in review/fr.md']);
  });

  it('passes the near miss: the same later key, listed for review, falls back to English', () => {
    expect(
      check(
        good({
          'en/common.json': { ...EN['en/common.json'], later: 'Later' },
          'review/fr.md': '| Key | English | Translation |\n|---|---|---|\n| `common:later` | Later | |\n',
        }),
      ),
    ).toEqual([]);
  });

  it('FAILS: a baseline key missing, even when listed for review', () => {
    expect(
      check(
        good({
          'fr/common.json': { hello: 'Bonjour {{name}}', terms: 'Lire <0>les conditions</0>' },
          'fr/_provenance.json': { ...FR_PROVENANCE, 'common:cancel': undefined },
          'review/fr.md': '`common:cancel`',
        }),
      ),
    ).toEqual(['fr: offered, but common:cancel is missing and in its baseline']);
  });

  it('FAILS: a legacy entry edited away from the value it records', () => {
    expect(check(good({ 'fr/common.json': { cancel: 'Annuler.', hello: 'Bonjour {{name}}', terms: 'Lire <0>les conditions</0>' } }))).toEqual([
      'fr: common:cancel differs from the legacy value it records (common.cancel)',
    ]);
  });

  it('FAILS: provenance naming a key English does not have, and an entry with none', () => {
    const problems = check(
      good({
        'fr/_provenance.json': { ...FR_PROVENANCE, 'common:gone': { source: 'reviewed' }, 'common:cancel': undefined },
      }),
    );
    expect(problems).toEqual([
      'fr: common:cancel has no provenance',
      'fr: provenance names common:gone, not an English key',
    ]);
  });

  it('FAILS: a catalogue that does not parse', () => {
    expect(check(good({ 'fr/common.json': '{ "cancel": ' }))[0]).toMatch(/fr[\\/]common\.json: does not parse/);
  });

  it('FAILS: offered.json off its schema, or offering a language outside the table', () => {
    expect(check(good({ 'offered.json': { en: { baseline: [] }, fr: { baseline: ['b', 'a'] } } }))).toEqual([
      'offered.json: en must be {}',
      "offered.json: fr's baseline must be sorted and without repeats",
    ]);
    expect(check(good(), ['en'])).toEqual([
      'offered.json: fr is offered but not in the language table',
      'fr: a catalogue for a language not in the language table',
    ]);
    expect(check({ ...EN, 'offered.json': { en: {}, fr: { baseline: ['common:cancel'] } } })).toEqual([
      'offered.json: fr is offered but has no catalogue',
    ]);
  });
});

describe('placeholders', () => {
  it('reads interpolations, format arguments and numbered tags', () => {
    expect(placeholders('{{ count, number }} of <1>{{name}}</1> <2/>')).toEqual(['</1>', '<1>', '<2/>', '{{count}}', '{{name}}']);
  });
});

describe('the language table', () => {
  it('knows only the eight standard codes', () => {
    expect([...KNOWN_CODES].sort()).toEqual(['ar', 'bs', 'en', 'fr', 'id', 'ta', 'tr', 'ur']);
  });
});
