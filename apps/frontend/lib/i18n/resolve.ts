/**
 * Which language the interface starts in (#499, spec "The language in force
 * at start"). Pure: storage and the device are read by the caller.
 *
 * The first of these that holds:
 *   1. the choice saved on this device (`ansari-language`);
 *   2. the legacy apps' `ac-language`, mapped (`tur` → `tr`, `tml` → `ta`);
 *   3. the first of the device's preferred languages that is offered,
 *      matched on the language subtag;
 *   4. English.
 *
 * A stored value that cannot be used now is ignored for this start and
 * KEPT: nothing here asks for it to be overwritten, so the language returns
 * once it is offered. The legacy value is copied under the new key only
 * when the new key was read and is empty.
 */
import { normalizeCode } from './languages';

/** A storage read: a failed read is not an empty one. */
export type StoredRead = { ok: true; value: string | null } | { ok: false };

export interface ResolveInput {
  saved: StoredRead;
  legacy: StoredRead;
  /** The device's preferred languages, most preferred first (BCP 47 tags). */
  deviceLocales: readonly string[];
  /** Codes the device's language may select. */
  offered: readonly string[];
  /** Codes a stored choice may select; the offered ones unless the build shows drafts. */
  selectable?: readonly string[];
}

export interface Resolution {
  language: string;
  /** A code to save under the new key (the mapped legacy value), or null. */
  save: string | null;
  /** Which step chose the language. */
  from: 'saved' | 'legacy' | 'device' | 'default';
}

export function resolveLanguage({
  saved,
  legacy,
  deviceLocales,
  offered,
  selectable = offered,
}: ResolveInput): Resolution {
  const savedCode = saved.ok ? normalizeCode(saved.value) : null;
  const legacyCode = legacy.ok ? normalizeCode(legacy.value) : null;
  const save = saved.ok && saved.value === null && legacyCode !== null ? legacyCode : null;

  if (savedCode !== null && selectable.includes(savedCode)) {
    return { language: savedCode, save: null, from: 'saved' };
  }
  if (legacyCode !== null && selectable.includes(legacyCode)) {
    return { language: legacyCode, save, from: 'legacy' };
  }
  for (const locale of deviceLocales) {
    const code = normalizeCode(locale);
    if (code !== null && offered.includes(code)) return { language: code, save, from: 'device' };
  }
  return { language: 'en', save, from: 'default' };
}
