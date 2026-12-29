import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nManager } from 'react-native';

import { bootLanguage } from './boot';
import { chooseLanguage } from './choose';
import { i18n } from './index';
import { setDraftsShown } from './languages';
import { DIRECTION_RELOAD_KEY, LANGUAGE_KEY, LEGACY_LANGUAGE_KEY, readStoredLanguages, saveLanguage } from './store';

/** An AsyncStorage in memory, with switches to make a read or a write fail. */
const storage = vi.hoisted(() => {
  const items = new Map<string, string>();
  const state = { failReads: false, failWrites: false };
  return {
    items,
    state,
    module: {
      getItem: async (key: string) => {
        if (state.failReads) throw new Error('read failed');
        return items.get(key) ?? null;
      },
      setItem: async (key: string, value: string) => {
        if (state.failWrites) throw new Error('write failed');
        items.set(key, value);
      },
      removeItem: async (key: string) => {
        if (state.failWrites) throw new Error('write failed');
        items.delete(key);
      },
    },
  };
});
const device = vi.hoisted(() => ({ locales: [] as string[], drafts: false }));

vi.mock('@react-native-async-storage/async-storage', () => ({ default: storage.module }));
vi.mock('./device', () => ({ deviceLanguages: async () => device.locales }));
vi.mock('./drafts', () => ({ readDraftSwitch: async () => device.drafts }));
/** The native layout's direction (`I18nManager`), and the update runtime's restart. */
const native = vi.hoisted(() => ({ rtl: false, reload: async (): Promise<void> => {} }));
const reloadAsync = vi.hoisted(() => vi.fn());
vi.mock('expo-updates', () => ({ reloadAsync }));

beforeEach(async () => {
  native.rtl = false;
  reloadAsync.mockReset();
  reloadAsync.mockImplementation(() => native.reload());
  vi.spyOn(I18nManager, 'getConstants').mockImplementation(() => ({ isRTL: native.rtl }) as never);
  vi.spyOn(I18nManager, 'forceRTL').mockImplementation(() => {});
  storage.items.clear();
  storage.state.failReads = false;
  storage.state.failWrites = false;
  device.locales = [];
  device.drafts = false;
  await i18n.changeLanguage('en');
});
afterEach(() => {
  setDraftsShown(false);
  vi.restoreAllMocks();
});

describe('store', () => {
  it('reads both keys, and a failed read is a failure, not an empty value', async () => {
    storage.items.set(LANGUAGE_KEY, 'en');
    expect(await readStoredLanguages()).toEqual({ saved: { ok: true, value: 'en' }, legacy: { ok: true, value: null } });
    storage.state.failReads = true;
    expect(await readStoredLanguages()).toEqual({ saved: { ok: false }, legacy: { ok: false } });
  });

  it('a save reports whether it was written, and never throws', async () => {
    expect(await saveLanguage('en')).toBe(true);
    expect(storage.items.get(LANGUAGE_KEY)).toBe('en');
    storage.state.failWrites = true;
    expect(await saveLanguage('fr')).toBe(false);
    expect(storage.items.get(LANGUAGE_KEY)).toBe('en');
  });
});

describe('bootLanguage', () => {
  it('ac-language=tur is written under the new key as tr, the legacy key is left, and the screen stays English while Turkish is not offered', async () => {
    storage.items.set(LEGACY_LANGUAGE_KEY, 'tur');
    expect(await bootLanguage()).toMatchObject({ language: 'en', save: 'tr' });
    expect(storage.items.get(LANGUAGE_KEY)).toBe('tr');
    expect(storage.items.get(LEGACY_LANGUAGE_KEY)).toBe('tur');
    expect(i18n.language).toBe('en');
  });

  it('an unknown stored code is ignored and still in storage afterwards', async () => {
    storage.items.set(LANGUAGE_KEY, 'klingon');
    storage.items.set(LEGACY_LANGUAGE_KEY, 'tur');
    expect(await bootLanguage()).toMatchObject({ language: 'en', from: 'default', save: null });
    expect(storage.items.get(LANGUAGE_KEY)).toBe('klingon');
  });

  it('a storage read failure falls back to the device, and writes nothing', async () => {
    storage.state.failReads = true;
    device.locales = ['en-GB'];
    expect(await bootLanguage()).toMatchObject({ language: 'en', from: 'device' });
    expect(storage.items.size).toBe(0);
  });

  it('a failed save of the migrated value still starts the app', async () => {
    storage.items.set(LEGACY_LANGUAGE_KEY, 'tur');
    storage.state.failWrites = true;
    expect(await bootLanguage()).toMatchObject({ language: 'en' });
  });
});

describe('chooseLanguage', () => {
  it('applies and saves a language with a catalogue', async () => {
    expect(await chooseLanguage('en')).toEqual({ applied: true, saved: true });
    expect(storage.items.get(LANGUAGE_KEY)).toBe('en');
  });

  it('applies for the session when the save fails', async () => {
    storage.state.failWrites = true;
    expect(await chooseLanguage('en')).toEqual({ applied: true, saved: false });
    expect(i18n.language).toBe('en');
  });

  it('refuses a code with no catalogue, saving nothing', async () => {
    expect(await chooseLanguage('xx')).toEqual({ applied: false, reason: 'unknown' });
    expect(storage.items.has(LANGUAGE_KEY)).toBe(false);
  });
});

describe('bootLanguage, native: text and layout direction never disagree (#499)', () => {
  // Arabic is selectable only in a build that shows drafts, which is where
  // it can be stored and resolved today.
  beforeEach(() => {
    device.drafts = true;
  });

  it('a stored Arabic choice in an LTR layout: sets the guard, forceRTL(true), then one restart', async () => {
    storage.items.set(LANGUAGE_KEY, 'ar');
    await bootLanguage();
    expect(storage.items.get(DIRECTION_RELOAD_KEY)).toBe('1');
    expect(I18nManager.forceRTL).toHaveBeenCalledWith(true);
    expect(reloadAsync).toHaveBeenCalledTimes(1);
    const forced = vi.mocked(I18nManager.forceRTL).mock.invocationCallOrder[0];
    expect(forced).toBeLessThan(reloadAsync.mock.invocationCallOrder[0]);
  });

  it('the second start, still mismatched with the guard set: no restart, and English, which matches the LTR layout', async () => {
    storage.items.set(LANGUAGE_KEY, 'ar');
    storage.items.set(DIRECTION_RELOAD_KEY, '1');
    expect(await bootLanguage()).toMatchObject({ language: 'en' });
    expect(reloadAsync).not.toHaveBeenCalled();
    expect(i18n.language).toBe('en');
    // Set for the next start all the same.
    expect(I18nManager.forceRTL).toHaveBeenCalledWith(true);
    // The choice is kept.
    expect(storage.items.get(LANGUAGE_KEY)).toBe('ar');
  });

  it('a restart that is unavailable leaves English on screen in the LTR layout, the guard set', async () => {
    storage.items.set(LANGUAGE_KEY, 'ar');
    native.reload = async () => {
      throw new Error('no update runtime');
    };
    expect(await bootLanguage()).toMatchObject({ language: 'en' });
    expect(i18n.language).toBe('en');
    expect(storage.items.get(DIRECTION_RELOAD_KEY)).toBe('1');
    native.reload = async () => {};
  });

  it('an English choice in an RTL layout (the OS kept the old flag): forceRTL(false), one restart, and Arabic meanwhile', async () => {
    native.rtl = true;
    storage.items.set(LANGUAGE_KEY, 'en');
    expect(await bootLanguage()).toMatchObject({ language: 'ar' });
    expect(I18nManager.forceRTL).toHaveBeenCalledWith(false);
    expect(reloadAsync).toHaveBeenCalledTimes(1);
  });

  it('a match makes no restart, and clears the guard', async () => {
    native.rtl = true;
    storage.items.set(LANGUAGE_KEY, 'ar');
    storage.items.set(DIRECTION_RELOAD_KEY, '1');
    expect(await bootLanguage()).toMatchObject({ language: 'ar' });
    expect(reloadAsync).not.toHaveBeenCalled();
    expect(I18nManager.forceRTL).not.toHaveBeenCalled();
    expect(storage.items.has(DIRECTION_RELOAD_KEY)).toBe(false);
    expect(i18n.language).toBe('ar');
  });

  it('English in the LTR layout, the everyday start: nothing happens', async () => {
    expect(await bootLanguage()).toMatchObject({ language: 'en' });
    expect(reloadAsync).not.toHaveBeenCalled();
    expect(I18nManager.forceRTL).not.toHaveBeenCalled();
  });

  it('a guard that cannot be written means no restart (it could loop), only forceRTL for the next start', async () => {
    storage.items.set(LANGUAGE_KEY, 'ar');
    storage.state.failWrites = true;
    expect(await bootLanguage()).toMatchObject({ language: 'en' });
    expect(reloadAsync).not.toHaveBeenCalled();
    expect(I18nManager.forceRTL).toHaveBeenCalledWith(true);
  });

  it('a guard that cannot be read counts as tried: no restart', async () => {
    storage.items.set(LANGUAGE_KEY, 'ar');
    const { getItem } = storage.module;
    storage.module.getItem = async (key: string) => {
      if (key === DIRECTION_RELOAD_KEY) throw new Error('read failed');
      return getItem(key);
    };
    try {
      expect(await bootLanguage()).toMatchObject({ language: 'en' });
      expect(reloadAsync).not.toHaveBeenCalled();
    } finally {
      storage.module.getItem = getItem;
    }
  });
});

describe('drafts reach only a build that shows them (#509 review, fix 3)', () => {
  it('a build that shows no drafts registers none at boot', async () => {
    const add = vi.spyOn(i18n, 'addResourceBundle');
    await bootLanguage();
    expect(add).not.toHaveBeenCalled();
  });

  it('a build that shows drafts registers every catalogue at boot, before choosing', async () => {
    device.drafts = true;
    const add = vi.spyOn(i18n, 'addResourceBundle');
    const change = vi.spyOn(i18n, 'changeLanguage');
    storage.items.set(LANGUAGE_KEY, 'fr');
    expect(await bootLanguage()).toMatchObject({ language: 'fr' });
    expect(add).toHaveBeenCalledWith('ar', 'common', expect.any(Object), true, true);
    expect(add.mock.invocationCallOrder[0]).toBeLessThan(change.mock.invocationCallOrder[0]);
  });

  it('production, a mirrored flag left by a preview build, only English offered, restart unavailable: English this run, forceRTL(false) for the next', async () => {
    native.rtl = true;
    storage.items.set(LANGUAGE_KEY, 'en');
    native.reload = async () => {
      throw new Error('no restart');
    };
    try {
      expect(await bootLanguage()).toMatchObject({ language: 'en' });
      expect(I18nManager.forceRTL).toHaveBeenCalledWith(false);
      expect(i18n.language).toBe('en');
    } finally {
      native.reload = async () => {};
    }
  });
});
