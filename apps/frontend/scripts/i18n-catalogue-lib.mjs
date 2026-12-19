/**
 * The interface catalogues on disk (#499), read the one way the catalogue
 * test, the review-list generator and the legacy import all read them.
 * Plain Node, no dependencies.
 *
 *   locales/<lang>/<ns>.json        one namespace of one language (flat keys)
 *   locales/<lang>/_provenance.json where each entry came from, per key:
 *                                   {"source":"legacy","ref":"<ns>.<key>","value":"…"},
 *                                   {"source":"draft"} or {"source":"reviewed"}
 *   locales/offered.json            the offered languages: "en": {}, and for any
 *                                   other "<code>": {"pending": [<keys>]}: the keys of
 *                                   that language allowed to be a draft or missing,
 *                                   because their English arrived after it was
 *                                   offered. The offering commit writes `[]`.
 *   locales/review/<lang>.md        what the reviewer receives
 *
 * Keys are written `<ns>:<key>`, as `t` takes them (`common` included).
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const PROVENANCE_FILE = '_provenance.json';
export const PROVENANCE_SOURCES = ['legacy', 'draft', 'reviewed'];

const PLURAL = /_(zero|one|two|few|many|other)$/;

/** Nested JSON as `prefix.key` → string. A value that is neither string nor object is reported. */
export function flatten(object, prefix = '', out = {}, bad = []) {
  for (const [key, value] of Object.entries(object)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === 'string') out[path] = value;
    else if (value && typeof value === 'object' && !Array.isArray(value)) flatten(value, path, out, bad);
    else bad.push(path);
  }
  return out;
}

/** A language's CLDR plural categories, in CLDR's order (`zero one two few many other`). */
export function pluralForms(lang) {
  const order = ['zero', 'one', 'two', 'few', 'many', 'other'];
  const found = new Intl.PluralRules(lang).resolvedOptions().pluralCategories;
  return order.filter((form) => found.includes(form));
}

/**
 * The keys `lang`'s catalogue has: English's, with each plural in the
 * language's own forms (Arabic's `_zero` … `_other` for English's `_one`
 * and `_other`), in English's order.
 */
export function languageKeys(english, lang) {
  const forms = pluralForms(lang);
  const keys = [];
  const seen = new Set();
  for (const key of Object.keys(english)) {
    const base = pluralBase(key);
    if (base === null) keys.push(key);
    else if (!seen.has(base)) {
      seen.add(base);
      for (const form of forms) keys.push(`${base}_${form}`);
    }
  }
  return keys;
}

/** The English a language's key translates: the key itself, or its plural's `_one` for `_one` and `_other` for any other form. */
export function englishText(english, key) {
  if (key in english) return english[key];
  const base = pluralBase(key);
  return base === null ? undefined : english[`${base}_other`];
}

/** Every `{{name}}` and `<n>` / `</n>` / `<n/>` in a message, sorted. */
export function placeholders(message, { ignoreCount = false } = {}) {
  const found = [
    ...[...message.matchAll(/\{\{\s*([^}\s,]+)[^}]*\}\}/g)].map((m) => `{{${m[1]}}}`),
    ...[...message.matchAll(/<\/?\d+\s*\/?>/g)].map((m) => m[0].replace(/\s/g, '')),
  ];
  return found.filter((p) => !(ignoreCount && p === '{{count}}')).sort();
}

/** A plural form's base (`n_sources_few` → `n_sources`), or null for a plain key. */
export function pluralBase(key) {
  return PLURAL.test(key) ? key.replace(PLURAL, '') : null;
}

function readJson(path, problems) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    problems.push(`${path}: does not parse (${error instanceof Error ? error.message : String(error)})`);
    return null;
  }
}

/** One language's catalogue as `ns:key` → message, plus its provenance (null if absent). */
export function readLanguage(localesDir, lang, problems = []) {
  const dir = join(localesDir, lang);
  const messages = {};
  let provenance = null;
  for (const file of readdirSync(dir).sort()) {
    if (!file.endsWith('.json')) continue;
    const json = readJson(join(dir, file), problems);
    if (json === null) continue;
    if (file === PROVENANCE_FILE) {
      provenance = json;
      continue;
    }
    const ns = file.slice(0, -'.json'.length);
    const bad = [];
    for (const [key, value] of Object.entries(flatten(json, '', {}, bad))) messages[`${ns}:${key}`] = value;
    for (const key of bad) problems.push(`${lang}/${file}: ${key} is not a string`);
  }
  return { messages, provenance };
}

/** The language directories under `locales/` (not `review/`). */
export function languageDirs(localesDir) {
  return readdirSync(localesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== 'review')
    .map((entry) => entry.name)
    .sort();
}

/** The keys a review list names: every `` `ns:key` `` in it. */
export function reviewListKeys(localesDir, lang) {
  const path = join(localesDir, 'review', `${lang}.md`);
  if (!existsSync(path)) return new Set();
  return new Set([...readFileSync(path, 'utf8').matchAll(/`([a-z][\w-]*:[^`\s]+)`/gi)].map((m) => m[1]));
}

/** The English message a language's key is compared with: the same key, or its plural's `_other`. */
function englishFor(english, key) {
  if (key in english) return english[key];
  const base = pluralBase(key);
  return base === null ? undefined : english[`${base}_other`];
}

/**
 * Every rule the catalogue test enforces, over a `locales/` directory.
 * Returns the problems found (empty is a pass) and what was checked, so a
 * pass can be shown not to be vacuous.
 *
 * @param {{ localesDir: string, languages: string[] }} options
 *   `languages`: the codes the app's language table knows (`languages.ts`).
 */
export function checkCatalogues({ localesDir, languages }) {
  const problems = [];
  const checked = { englishKeys: 0, languages: [], entries: 0 };

  const english = readLanguage(localesDir, 'en', problems).messages;
  checked.englishKeys = Object.keys(english).length;
  if (checked.englishKeys === 0) problems.push('en: no English keys found');

  // offered.json: one schema.
  const offered = readJson(join(localesDir, 'offered.json'), problems) ?? {};
  if (typeof offered !== 'object' || Array.isArray(offered)) problems.push('offered.json: not an object');
  for (const [code, entry] of Object.entries(offered)) {
    if (!languages.includes(code)) problems.push(`offered.json: ${code} is offered but not in the language table`);
    if (code === 'en') {
      if (JSON.stringify(entry) !== '{}') problems.push('offered.json: en must be {}');
      continue;
    }
    const pending = entry?.pending;
    if (
      !entry ||
      typeof entry !== 'object' ||
      !Array.isArray(pending) ||
      pending.some((k) => typeof k !== 'string') ||
      Object.keys(entry).some((k) => k !== 'pending')
    ) {
      problems.push(`offered.json: ${code} must be {"pending": [<keys>]}`);
    } else if (JSON.stringify(pending) !== JSON.stringify([...new Set(pending)].sort())) {
      problems.push(`offered.json: ${code}'s pending must be sorted and without repeats`);
    }
  }
  if (!('en' in offered)) problems.push('offered.json: en is not offered');

  for (const lang of languageDirs(localesDir)) {
    if (lang === 'en') continue;
    checked.languages.push(lang);
    if (!languages.includes(lang)) problems.push(`${lang}: a catalogue for a language not in the language table`);
    const { messages, provenance } = readLanguage(localesDir, lang, problems);
    checked.entries += Object.keys(messages).length;
    if (provenance === null) {
      problems.push(`${lang}: no ${PROVENANCE_FILE}`);
      continue;
    }

    // Every entry has a provenance, every provenance names a key, and a
    // legacy entry still says what was copied.
    for (const key of Object.keys(messages)) {
      if (englishFor(english, key) === undefined) problems.push(`${lang}: ${key} is not an English key`);
      if (!(key in provenance)) problems.push(`${lang}: ${key} has no provenance`);
    }
    for (const [key, record] of Object.entries(provenance)) {
      if (englishFor(english, key) === undefined) problems.push(`${lang}: provenance names ${key}, not an English key`);
      if (!record || !PROVENANCE_SOURCES.includes(record.source)) {
        problems.push(`${lang}: ${key} has provenance ${JSON.stringify(record)}`);
        continue;
      }
      if (record.source === 'legacy') {
        if (typeof record.ref !== 'string' || typeof record.value !== 'string') {
          problems.push(`${lang}: ${key} is legacy without its ref and value`);
        } else if (messages[key] !== record.value) {
          problems.push(`${lang}: ${key} differs from the legacy value it records (${record.ref})`);
        }
      }
    }

    // Placeholders match English.
    for (const [key, message] of Object.entries(messages)) {
      const source = englishFor(english, key);
      if (source === undefined) continue;
      const plural = pluralBase(key) !== null;
      const ours = placeholders(message, { ignoreCount: plural });
      const theirs = placeholders(source, { ignoreCount: plural });
      if (JSON.stringify(ours) !== JSON.stringify(theirs)) {
        problems.push(`${lang}: ${key} has placeholders ${ours.join(' ') || '(none)'}, English has ${theirs.join(' ') || '(none)'}`);
      }
    }

    // A plural carries every form of the language's own, and no other.
    const forms = pluralForms(lang);
    const bases = new Map();
    for (const key of Object.keys(messages)) {
      const base = pluralBase(key);
      if (base !== null) (bases.get(base) ?? bases.set(base, new Set()).get(base)).add(key.slice(base.length + 1));
    }
    for (const [base, has] of bases) {
      const lacking = forms.filter((form) => !has.has(form));
      const extra = [...has].filter((form) => !forms.includes(form));
      if (lacking.length) problems.push(`${lang}: ${base} lacks the plural forms ${lacking.join(', ')}`);
      if (extra.length) problems.push(`${lang}: ${base} has plural forms ${lang} does not use: ${extra.join(', ')}`);
    }

    // The offering gate. Every key the language carries (its OWN plural
    // forms included: Arabic's `_few` is no English key) must be reviewed
    // or legacy, unless `pending` names it. A pending key must really be a
    // draft or missing, and be in the review list. So nothing unreviewed
    // passes by being left out of a list: it passes only by being named.
    if (lang in offered) {
      const pending = new Set(Array.isArray(offered[lang]?.pending) ? offered[lang].pending : []);
      const listed = reviewListKeys(localesDir, lang);
      const keys = languageKeys(english, lang);
      const known = new Set(keys);
      for (const key of keys) {
        const missing = !(key in messages);
        const draft = provenance[key]?.source === 'draft';
        if (!missing && !draft) {
          if (pending.has(key)) problems.push(`${lang}: offered, and ${key} is pending but not a draft: take it out of pending`);
          continue;
        }
        if (!pending.has(key)) {
          problems.push(`${lang}: offered, but ${key} is ${missing ? 'missing' : 'a draft'} and not pending`);
        } else if (!listed.has(key)) {
          problems.push(`${lang}: offered, and ${key} is pending but not in review/${lang}.md`);
        }
      }
      for (const key of pending) {
        if (!known.has(key)) problems.push(`${lang}: offered, and its pending names ${key}, not one of its keys`);
      }
    }
  }
  const dirs = new Set(languageDirs(localesDir));
  for (const code of Object.keys(offered)) {
    if (!dirs.has(code)) problems.push(`offered.json: ${code} is offered but has no catalogue`);
  }
  return { problems, checked };
}
