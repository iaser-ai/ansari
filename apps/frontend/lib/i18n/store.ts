/**
 * The interface language saved on this device (#499): `ansari-language` in
 * AsyncStorage (localStorage on the web). The account does not carry it.
 *
 * Every function turns a storage failure into a result and never throws:
 * a language that cannot be read or saved must not stop the app starting.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { StoredRead } from './resolve';

export const LANGUAGE_KEY = 'ansari-language';
/** The legacy apps' key, read and never written or removed. */
export const LEGACY_LANGUAGE_KEY = 'ac-language';

async function read(key: string): Promise<StoredRead> {
  try {
    return { ok: true, value: await AsyncStorage.getItem(key) };
  } catch {
    return { ok: false };
  }
}

/** The saved choice and the legacy one, each read on its own. */
export async function readStoredLanguages(): Promise<{ saved: StoredRead; legacy: StoredRead }> {
  const [saved, legacy] = await Promise.all([read(LANGUAGE_KEY), read(LEGACY_LANGUAGE_KEY)]);
  return { saved, legacy };
}

/** Save the choice. True only when the write completed. */
export async function saveLanguage(code: string): Promise<boolean> {
  try {
    await AsyncStorage.setItem(LANGUAGE_KEY, code);
    return true;
  } catch {
    return false;
  }
}

/**
 * The one-shot guard on the start-time direction reload (`direction.ts`):
 * set just before the app restarts itself into the other direction, and
 * cleared once a start finds text and layout agreeing. While it is set no
 * start reloads again, so a reload that does not take cannot loop.
 */
export const DIRECTION_RELOAD_KEY = 'ansari-direction-reload';

/** Whether a start-time reload was already tried. A failed read counts as tried: no reload. */
export async function directionReloadTried(): Promise<boolean> {
  const flag = await read(DIRECTION_RELOAD_KEY);
  return !flag.ok || flag.value !== null;
}

/** Set the guard. True only when it was written: without it there is no reload. */
export async function markDirectionReload(): Promise<boolean> {
  try {
    await AsyncStorage.setItem(DIRECTION_RELOAD_KEY, '1');
    return true;
  } catch {
    return false;
  }
}

export async function clearDirectionReload(): Promise<void> {
  try {
    await AsyncStorage.removeItem(DIRECTION_RELOAD_KEY);
  } catch {
    // Left set: the next start that agrees tries again.
  }
}
