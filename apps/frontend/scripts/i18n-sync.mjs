/**
 * Bring every language's catalogue in step with English (#499). Run by hand
 * after adding, changing the plurals of, or removing an English key:
 *
 *   node scripts/i18n-sync.mjs
 *
 * For each language other than English:
 *   - a key it lacks (in its own plural forms) gets the English text as a
 *     `draft`, with a note asking for a translation. A reader never sees that
 *     draft: a build that does not show drafts registers none (lib/i18n), so
 *     the key falls back to English;
 *   - a key English no longer has is removed, with its provenance;
 *   - if the language is offered, `pending` in offered.json names exactly
 *     its draft or missing keys that were already pending, plus the ones
 *     added now (an offered language's reviewed key never becomes pending);
 *   - its review list (`locales/review/<lang>.md`) is regenerated.
 *
 * It never touches a translated value, and never marks anything reviewed.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { englishText, languageDirs, languageKeys, PROVENANCE_FILE, readLanguage } from './i18n-catalogue-lib.mjs';
import { reviewList } from './i18n-review.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const LOCALES = resolve(HERE, '..', 'locales');
export const NEW_KEY_NOTE = 'New English text, not yet translated: shown in English until reviewed.';

const sorted = (object) => Object.fromEntries(Object.entries(object).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);

/** Sync one language in `localesDir`; returns what changed. */
export function syncLanguage(localesDir, lang, offered) {
  const english = readLanguage(localesDir, 'en').messages;
  const { messages, provenance: read } = readLanguage(localesDir, lang);
  const provenance = { ...(read ?? {}) };
  const keys = languageKeys(english, lang);
  const known = new Set(keys);
  const added = keys.filter((key) => !(key in messages));
  const removed = Object.keys(messages).filter((key) => !known.has(key));

  const byNamespace = {};
  for (const [key, value] of Object.entries(messages)) {
    if (!known.has(key)) continue;
    const [ns, name] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
    (byNamespace[ns] ??= {})[name] = value;
  }
  for (const key of added) {
    const [ns, name] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
    (byNamespace[ns] ??= {})[name] = englishText(english, key);
    provenance[key] = { source: 'draft', note: NEW_KEY_NOTE };
  }
  for (const key of Object.keys(provenance)) if (!known.has(key)) delete provenance[key];
  for (const [ns, entries] of Object.entries(byNamespace)) writeJson(join(localesDir, lang, `${ns}.json`), sorted(entries));
  writeJson(join(localesDir, lang, PROVENANCE_FILE), sorted(provenance));

  if (lang in offered) {
    const before = new Set(offered[lang].pending ?? []);
    const pending = keys.filter(
      (key) => provenance[key]?.source === 'draft' && (before.has(key) || added.includes(key)),
    );
    offered[lang] = { pending: pending.sort() };
  }
  return { added, removed };
}

/** Sync every language under `localesDir`, then rewrite offered.json and the review lists. */
export function syncAll(localesDir = LOCALES) {
  const offeredPath = join(localesDir, 'offered.json');
  const offered = JSON.parse(readFileSync(offeredPath, 'utf8'));
  const report = {};
  for (const lang of languageDirs(localesDir)) {
    if (lang === 'en') continue;
    report[lang] = syncLanguage(localesDir, lang, offered);
  }
  writeJson(offeredPath, offered);
  mkdirSync(join(localesDir, 'review'), { recursive: true });
  for (const lang of Object.keys(report)) writeFileSync(join(localesDir, 'review', `${lang}.md`), reviewList(lang, localesDir));
  return report;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const [lang, { added, removed }] of Object.entries(syncAll())) {
    console.log(`${lang}: ${added.length} drafted, ${removed.length} removed`);
  }
}
