// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nManager } from 'react-native';

/**
 * The selector's choice on native (#499): a language of the other direction
 * restarts the app, after the reader's say, and never while an answer is
 * being written or when the choice cannot be saved. `I18nManager` and the
 * update runtime are mocked; the native direction module is the real one
 * (vitest resolves `lib/i18n/direction.ts`, not `.web.ts`).
 */

vi.mock('react-native-reanimated', async () => {
  const { Text, View } = await import('react-native');
  return {
    default: { View, Text },
    ReduceMotion: { System: 'system' },
    Easing: { bezier: () => () => 0 },
    cubicBezier: () => 'ease-out',
    useAnimatedStyle: (fn: () => object) => fn(),
  };
});
vi.mock('@expo/vector-icons', () => ({ Feather: () => null }));
vi.mock('@/components/Sheet', () => ({ Sheet: () => null }));
vi.mock('@/components/PressableScale', async () => {
  const { Pressable } = await import('react-native');
  return { PressableScale: Pressable };
});

const storage = vi.hoisted(() => ({ items: new Map<string, string>(), failWrites: false }));
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (key: string) => storage.items.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      if (storage.failWrites) throw new Error('write failed');
      storage.items.set(key, value);
    },
    removeItem: async (key: string) => void storage.items.delete(key),
  },
}));

const reloadAsync = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('expo-updates', () => ({ reloadAsync }));

const dialogs = vi.hoisted(() => ({
  confirmAction: vi.fn(async () => true),
  showNotice: vi.fn(),
}));
vi.mock('@/lib/notice', () => dialogs);
const toasts = vi.hoisted(() => Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }));
vi.mock('@/lib/toast', () => ({ toast: toasts }));

import { pickLanguage } from './LanguageSheet';
import { i18n } from '@/lib/i18n';
import { setAnswerStreaming } from '@/lib/i18n/busy';
import { LANGUAGE_KEY } from '@/lib/i18n/store';

beforeEach(async () => {
  storage.items.clear();
  storage.failWrites = false;
  reloadAsync.mockClear();
  dialogs.confirmAction.mockReset();
  dialogs.confirmAction.mockResolvedValue(true);
  dialogs.showNotice.mockClear();
  toasts.mockClear();
  toasts.error.mockClear();
  vi.spyOn(I18nManager, 'getConstants').mockImplementation(() => ({ isRTL: false }) as never);
  vi.spyOn(I18nManager, 'forceRTL').mockImplementation(() => {});
  await i18n.changeLanguage('en');
});
afterEach(() => {
  setAnswerStreaming(false);
  vi.restoreAllMocks();
});

describe('choosing a language of the other direction, on native', () => {
  it('is refused while an answer is being written, with the reviewed legacy words, and asks nothing', async () => {
    setAnswerStreaming(true);
    expect(await pickLanguage('ar')).toEqual({ applied: false, reason: 'busy' });
    expect(dialogs.showNotice).toHaveBeenCalledWith("Can't change language", expect.stringContaining('until Ansari has answered'));
    expect(dialogs.confirmAction).not.toHaveBeenCalled();
    expect(I18nManager.forceRTL).not.toHaveBeenCalled();
    expect(reloadAsync).not.toHaveBeenCalled();
    expect(storage.items.has(LANGUAGE_KEY)).toBe(false);
  });

  it('is refused when an answer starts while the restart question is open (#499, stage 2 re-run finding c)', async () => {
    dialogs.confirmAction.mockImplementation(async () => {
      setAnswerStreaming(true);
      return true;
    });
    expect(await pickLanguage('ar')).toEqual({ applied: false, reason: 'busy' });
    expect(storage.items.has(LANGUAGE_KEY)).toBe(false);
    expect(I18nManager.forceRTL).not.toHaveBeenCalled();
    expect(reloadAsync).not.toHaveBeenCalled();
  });

  it('is refused when the save fails: no forceRTL, no restart, and the reader is told', async () => {
    storage.failWrites = true;
    expect(await pickLanguage('ar')).toEqual({ applied: false, reason: 'not-saved' });
    expect(I18nManager.forceRTL).not.toHaveBeenCalled();
    expect(reloadAsync).not.toHaveBeenCalled();
    expect(toasts.error).toHaveBeenCalledWith("The language couldn't be saved on this device, so it wasn't changed.");
    expect(i18n.language).toBe('en');
  });

  it('on a confirmed restart: asks first, saves, then forceRTL(true), then restarts', async () => {
    await pickLanguage('ar');
    expect(dialogs.confirmAction).toHaveBeenCalledWith('Language', 'Ansari will restart to switch to \u2068العربية\u2069.', 'Restart');
    expect(storage.items.get(LANGUAGE_KEY)).toBe('ar');
    expect(I18nManager.forceRTL).toHaveBeenCalledWith(true);
    expect(reloadAsync).toHaveBeenCalledTimes(1);
    const asked = dialogs.confirmAction.mock.invocationCallOrder[0];
    const forced = vi.mocked(I18nManager.forceRTL).mock.invocationCallOrder[0];
    expect(asked).toBeLessThan(forced);
    expect(forced).toBeLessThan(reloadAsync.mock.invocationCallOrder[0]);
    // Shown from the next start: nothing changes language under the restart.
    expect(i18n.language).toBe('en');
  });

  it('Cancel changes nothing', async () => {
    dialogs.confirmAction.mockResolvedValue(false);
    expect(await pickLanguage('ar')).toEqual({ applied: false, reason: 'cancelled' });
    expect(storage.items.has(LANGUAGE_KEY)).toBe(false);
    expect(I18nManager.forceRTL).not.toHaveBeenCalled();
    expect(reloadAsync).not.toHaveBeenCalled();
  });

  it('a restart that throws: saved, direction set, "applies the next time"', async () => {
    reloadAsync.mockRejectedValueOnce(new Error('no update runtime'));
    expect(await pickLanguage('ar')).toEqual({ applied: false, reason: 'next-launch' });
    expect(storage.items.get(LANGUAGE_KEY)).toBe('ar');
    expect(I18nManager.forceRTL).toHaveBeenCalledWith(true);
    expect(toasts).toHaveBeenCalledWith('Applies the next time you open Ansari.');
  });
});

describe('choosing a language of the same direction', () => {
  it('applies at once and is saved, with no question and no restart', async () => {
    vi.spyOn(I18nManager, 'getConstants').mockImplementation(() => ({ isRTL: true }) as never);
    await i18n.changeLanguage('ar');
    expect(await pickLanguage('ar')).toEqual({ applied: true, saved: true });
    expect(dialogs.confirmAction).not.toHaveBeenCalled();
    expect(I18nManager.forceRTL).not.toHaveBeenCalled();
    expect(reloadAsync).not.toHaveBeenCalled();
  });

  it('English from English, even while an answer is being written', async () => {
    setAnswerStreaming(true);
    expect(await pickLanguage('en')).toEqual({ applied: true, saved: true });
    expect(reloadAsync).not.toHaveBeenCalled();
  });
});
