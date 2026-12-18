import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nManager } from 'react-native';

import { bootLanguage } from './boot';
import { i18n } from './index';
import { KNOWN_CODES, isOffered, setDraftsShown } from './languages';
import { LANGUAGE_KEY } from './store';

/**
 * Device-locale detection with every stage-3 language present (#499,
 * phase 9). `offered.json` offers English only until a review clears a
 * language, so this file offers all eight, as the commit that clears them
 * will, and boots on the real catalogues: the device's locale, in the form
 * devices report it, selects its language and the screen is in it.
 */
vi.mock('@/locales/offered.json', () => ({
  default: { en: {}, ar: { baseline: [] }, ur: { baseline: [] }, ta: { baseline: [] }, tr: { baseline: [] }, bs: { baseline: [] }, id: { baseline: [] }, fr: { baseline: [] } },
}));

const storage = vi.hoisted(() => {
  const items = new Map<string, string>();
  return {
    items,
    module: {
      getItem: async (key: string) => items.get(key) ?? null,
      setItem: async (key: string, value: string) => {
        items.set(key, value);
      },
      removeItem: async (key: string) => {
        items.delete(key);
      },
    },
  };
});
const device = vi.hoisted(() => ({ locales: [] as string[] }));

vi.mock('@react-native-async-storage/async-storage', () => ({ default: storage.module }));
vi.mock('./device', () => ({ deviceLanguages: async () => device.locales }));
vi.mock('./drafts', () => ({ readDraftSwitch: async () => false }));
vi.mock('expo-updates', () => ({ reloadAsync: vi.fn() }));

beforeEach(async () => {
  vi.spyOn(I18nManager, 'getConstants').mockImplementation(() => ({ isRTL: false }) as never);
  vi.spyOn(I18nManager, 'forceRTL').mockImplementation(() => {});
  storage.items.clear();
  device.locales = [];
  await i18n.changeLanguage('en');
});
afterEach(async () => {
  setDraftsShown(false);
  vi.restoreAllMocks();
  await i18n.changeLanguage('en');
});

describe('device-locale detection, every language offered', () => {
  it('offers all eight here, so the cases below test detection, not the gate', () => {
    for (const code of KNOWN_CODES) expect(isOffered(code), code).toBe(true);
  });

  it.each([
    ['tr-TR', 'tr', 'Geri'],
    ['ta-IN', 'ta', 'பின் செல்'],
    ['in-ID', 'id', 'Kembali'],
    ['id-ID', 'id', 'Kembali'],
    ['bs-BA', 'bs', 'Nazad'],
    ['fr-CA', 'fr', 'Retour'],
  ])('a device in %s starts in %s, in its own catalogue, and saves nothing', async (locale, code, back) => {
    device.locales = [locale];
    expect(await bootLanguage()).toMatchObject({ language: code, from: 'device', save: null });
    expect(i18n.language).toBe(code);
    expect(i18n.t('back')).toBe(back);
    expect(storage.items.has(LANGUAGE_KEY)).toBe(false);
  });

  it('the legacy codes a device never reports still resolve when stored: tur and tml', async () => {
    storage.items.set(LANGUAGE_KEY, 'tml');
    expect(await bootLanguage()).toMatchObject({ language: 'ta' });
    storage.items.set(LANGUAGE_KEY, 'tur');
    expect(await bootLanguage()).toMatchObject({ language: 'tr' });
  });
});
