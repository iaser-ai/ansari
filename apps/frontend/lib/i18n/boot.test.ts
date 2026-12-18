import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { bootLanguage } from './boot';
import { chooseLanguage } from './choose';
import { i18n } from './index';
import { setDraftsShown } from './languages';
import { LANGUAGE_KEY, LEGACY_LANGUAGE_KEY, readStoredLanguages, saveLanguage } from './store';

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
    },
  };
});
const device = vi.hoisted(() => ({ locales: [] as string[], drafts: false }));

vi.mock('@react-native-async-storage/async-storage', () => ({ default: storage.module }));
vi.mock('./device', () => ({ deviceLanguages: async () => device.locales }));
vi.mock('./drafts', () => ({ readDraftSwitch: async () => device.drafts }));

beforeEach(async () => {
  storage.items.clear();
  storage.state.failReads = false;
  storage.state.failWrites = false;
  device.locales = [];
  device.drafts = false;
  await i18n.changeLanguage('en');
});
afterEach(() => setDraftsShown(false));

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
    expect(await chooseLanguage('xx')).toEqual({ applied: false });
    expect(storage.items.has(LANGUAGE_KEY)).toBe(false);
  });
});
