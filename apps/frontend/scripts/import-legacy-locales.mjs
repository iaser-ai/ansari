/**
 * Generate a language's catalogue entries from the reviewed legacy
 * translations (#499). Run by hand when a language's catalogue is made
 * (phases 7 and 9), never by CI or tests: the legacy JSON is read only here.
 *
 *   node scripts/import-legacy-locales.mjs <lang>          write locales/<lang>/
 *   node scripts/import-legacy-locales.mjs <lang> --check  regenerate in memory
 *                                                          and diff; exit 1 on a diff
 *
 * For each entry of `scripts/legacy-map.json` (spec Appendix B, tables A and
 * B, minus `login.title`) the legacy value is copied into the catalogue
 * with provenance `{"source":"legacy","ref","value"}`, the value recorded so
 * the catalogue test can pin it without reading `legacy/*`. These become
 * `{"source":"draft"}` instead, with a note for the reviewer:
 *
 *   - a value missing in the legacy app (e.g. Urdu `login.forgot*`);
 *   - a value on which the legacy app and web copies disagree (Tamil);
 *   - a value equal to its English source (untranslated in legacy);
 *   - a `join` entry, built from several legacy values: only the joining
 *     words are new, but they are new.
 *
 * Every other English key is a draft until reviewed. An entry already marked
 * `reviewed` is never touched, and a draft's text already written is kept.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { PROVENANCE_FILE, flatten, languageKeys, readLanguage } from './i18n-catalogue-lib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = resolve(HERE, '..');
const REPO = resolve(APP, '..', '..');
const LOCALES = join(APP, 'locales');
const LEGACY_APP = join(REPO, 'legacy', 'frontend-app', 'src', 'i18n', 'locales');
const LEGACY_WEB = join(REPO, 'legacy', 'frontend-web', 'src', 'i18n', 'locales');

export const MAP = JSON.parse(readFileSync(join(HERE, 'legacy-map.json'), 'utf8'));

/** A legacy locale directory as `<ns>.<key>` → value. */
function readLegacy(dir) {
  const out = {};
  if (!existsSync(dir)) return out;
  for (const file of readdirSync(dir)) {
    if (!file.endsWith('.json')) continue;
    const ns = file.slice(0, -'.json'.length);
    const flat = flatten(JSON.parse(readFileSync(join(dir, file), 'utf8')));
    for (const [key, value] of Object.entries(flat)) out[`${ns}.${key}`] = value;
  }
  return out;
}

const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.trim() === b.trim();

/**
 * The catalogue `lang` should have: messages (`ns:key` → text) and
 * provenance, from the legacy JSON and what is already on disk.
 */
export function generate(lang) {
  const legacyCode = MAP.languages[lang];
  if (!legacyCode) throw new Error(`${lang}: not in legacy-map.json's languages`);
  const app = readLegacy(join(LEGACY_APP, legacyCode));
  const web = readLegacy(join(LEGACY_WEB, legacyCode));
  const legacyEnglish = readLegacy(join(LEGACY_APP, 'en'));
  const english = readLanguage(LOCALES, 'en').messages;
  const onDisk = existsSync(join(LOCALES, lang))
    ? readLanguage(LOCALES, lang)
    : { messages: {}, provenance: {} };
  const existing = onDisk.provenance ?? {};

  const messages = {};
  const provenance = {};
  const keepDraft = (key, note, suggestion) => {
    provenance[key] = note ? { source: 'draft', note } : { source: 'draft' };
    const text = onDisk.messages[key] ?? suggestion;
    if (typeof text === 'string') messages[key] = text;
  };

  const mapped = new Map(MAP.entries.map((entry) => [entry.key, entry]));
  for (const key of languageKeys(english, lang)) {
    if (existing[key]?.source === 'reviewed') {
      provenance[key] = existing[key];
      if (key in onDisk.messages) messages[key] = onDisk.messages[key];
      continue;
    }
    const entry = mapped.get(key);
    if (!entry) {
      keepDraft(key, existing[key]?.note);
      continue;
    }
    if (entry.join) {
      const refs = [...entry.join.matchAll(/\{\{([^}]+)\}\}/g)].map((m) => m[1]);
      const lacking = refs.filter((ref) => typeof app[ref] !== 'string');
      const built = lacking.length ? undefined : entry.join.replace(/\{\{([^}]+)\}\}/g, (_, ref) => app[ref]);
      keepDraft(key, `joined from ${refs.join(' + ')}: write the joining words${lacking.length ? `; legacy lacks ${lacking.join(', ')}` : ''}`, built);
      continue;
    }
    const value = app[entry.ref];
    if (typeof value !== 'string') {
      keepDraft(key, `legacy ${entry.ref} is missing`);
    } else if (typeof web[entry.ref] === 'string' && !same(value, web[entry.ref])) {
      keepDraft(key, `legacy app and web disagree on ${entry.ref}: app "${value}", web "${web[entry.ref]}"`, value);
    } else if (same(value, legacyEnglish[entry.ref]) || same(value, english[key])) {
      keepDraft(key, `legacy ${entry.ref} equals its English, untranslated`);
    } else {
      messages[key] = value;
      provenance[key] = { source: 'legacy', ref: entry.ref, value };
    }
  }
  return { messages, provenance };
}

/** The files `generate` would write: `<ns>.json` and `_provenance.json`, each sorted. */
function files({ messages, provenance }) {
  const byNs = {};
  for (const key of Object.keys(messages).sort()) {
    const [ns, ...rest] = key.split(':');
    (byNs[ns] ??= {})[rest.join(':')] = messages[key];
  }
  const out = {};
  for (const [ns, entries] of Object.entries(byNs)) out[`${ns}.json`] = entries;
  out[PROVENANCE_FILE] = Object.fromEntries(Object.keys(provenance).sort().map((k) => [k, provenance[k]]));
  return out;
}

/** Differences between a regenerated legacy entry and the one on disk. */
export function check(lang) {
  const fresh = generate(lang);
  const disk = readLanguage(LOCALES, lang);
  const diffs = [];
  for (const [key, record] of Object.entries(disk.provenance ?? {})) {
    if (record.source !== 'legacy') continue;
    const now = fresh.provenance[key];
    if (now?.source !== 'legacy' || now.ref !== record.ref || now.value !== record.value) {
      diffs.push(`${key}: on disk ${JSON.stringify(record)}, regenerated ${JSON.stringify(now)}`);
    } else if (disk.messages[key] !== record.value) {
      diffs.push(`${key}: catalogue "${disk.messages[key]}" differs from the recorded legacy value "${record.value}"`);
    }
  }
  for (const [key, record] of Object.entries(fresh.provenance)) {
    if (record.source === 'legacy' && disk.provenance?.[key]?.source !== 'legacy' && disk.provenance?.[key]?.source !== 'reviewed') {
      diffs.push(`${key}: regenerates as legacy ${record.ref}, on disk ${JSON.stringify(disk.provenance?.[key])}`);
    }
  }
  return diffs;
}

function main(argv) {
  const [lang, flag] = argv;
  if (!lang || (flag && flag !== '--check')) {
    console.error('usage: node scripts/import-legacy-locales.mjs <lang> [--check]');
    return 2;
  }
  if (flag === '--check') {
    const diffs = check(lang);
    for (const diff of diffs) console.log(diff);
    const legacy = Object.values(readLanguage(LOCALES, lang).provenance ?? {}).filter((r) => r.source === 'legacy').length;
    console.log(`${lang}: ${legacy} legacy entries checked, ${diffs.length} differences`);
    return diffs.length ? 1 : 0;
  }
  const generated = generate(lang);
  const dir = join(LOCALES, lang);
  mkdirSync(dir, { recursive: true });
  for (const [file, content] of Object.entries(files(generated))) {
    writeFileSync(join(dir, file), `${JSON.stringify(content, null, 2)}\n`);
  }
  const counts = {};
  for (const record of Object.values(generated.provenance)) counts[record.source] = (counts[record.source] ?? 0) + 1;
  console.log(`${lang}: wrote locales/${lang}/ — ${JSON.stringify(counts)}`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
