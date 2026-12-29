import { describe, expect, it } from 'vitest';
import { resolveLanguage, type StoredRead } from './resolve';

const none: StoredRead = { ok: true, value: null };
const failed: StoredRead = { ok: false };
const stored = (value: string): StoredRead => ({ ok: true, value });
const ALL = ['en', 'ar', 'ur', 'ta', 'tr', 'bs', 'id', 'fr'];

describe('resolveLanguage: saved → ac-language → device → English', () => {
  it('a saved choice wins over the legacy value and the device', () => {
    expect(
      resolveLanguage({ saved: stored('fr'), legacy: stored('tur'), deviceLocales: ['ar-SA'], offered: ALL }),
    ).toEqual({ language: 'fr', save: null, from: 'saved' });
  });

  it('ac-language=tur gives tr and asks for it to be saved under the new key', () => {
    expect(resolveLanguage({ saved: none, legacy: stored('tur'), deviceLocales: [], offered: ALL })).toEqual({
      language: 'tr',
      save: 'tr',
      from: 'legacy',
    });
  });

  it('tml gives ta', () => {
    expect(resolveLanguage({ saved: none, legacy: stored('tml'), deviceLocales: [], offered: ALL }).language).toBe('ta');
  });

  it('the legacy value is saved under the new key even while its language is not offered, and English is used', () => {
    expect(resolveLanguage({ saved: none, legacy: stored('tur'), deviceLocales: [], offered: ['en'] })).toEqual({
      language: 'en',
      save: 'tr',
      from: 'default',
    });
  });

  it('a saved key, even an unusable one, is never overwritten by the legacy value', () => {
    expect(resolveLanguage({ saved: stored('xx'), legacy: stored('tur'), deviceLocales: [], offered: ALL })).toEqual({
      language: 'tr',
      save: null,
      from: 'legacy',
    });
  });

  it.each([
    ['tr-TR', 'tr'],
    ['ta-IN', 'ta'],
    ['ar-SA', 'ar'],
    ['in-ID', 'id'],
  ])('device locale %s selects %s when it is offered', (locale, code) => {
    expect(resolveLanguage({ saved: none, legacy: none, deviceLocales: [locale], offered: ALL })).toEqual({
      language: code,
      save: null,
      from: 'device',
    });
  });

  it.each(['tr-TR', 'ta-IN', 'ar-SA', 'in-ID'])('device locale %s gives English when its language is not offered', (locale) => {
    expect(resolveLanguage({ saved: none, legacy: none, deviceLocales: [locale], offered: ['en'] })).toEqual({
      language: 'en',
      save: null,
      from: 'default',
    });
  });

  it('takes the first offered device language, skipping the ones not offered', () => {
    expect(
      resolveLanguage({ saved: none, legacy: none, deviceLocales: ['de-DE', 'fr-CA', 'ar'], offered: ['en', 'fr', 'ar'] })
        .language,
    ).toBe('fr');
  });

  it('an unknown stored code is ignored and nothing asks to overwrite it', () => {
    expect(resolveLanguage({ saved: stored('klingon'), legacy: none, deviceLocales: ['fr-FR'], offered: ALL })).toEqual({
      language: 'fr',
      save: null,
      from: 'device',
    });
  });

  it('a saved language that is not offered is ignored for this start and kept', () => {
    expect(resolveLanguage({ saved: stored('ar'), legacy: none, deviceLocales: [], offered: ['en'] })).toEqual({
      language: 'en',
      save: null,
      from: 'default',
    });
  });

  it('a stored choice may select a draft language in a build that shows drafts; the device may not', () => {
    const input = { legacy: none, offered: ['en'], selectable: ['en', 'ar'] };
    expect(resolveLanguage({ ...input, saved: stored('ar'), deviceLocales: [] }).language).toBe('ar');
    expect(resolveLanguage({ ...input, saved: none, deviceLocales: ['ar-EG'] }).language).toBe('en');
  });

  it('a storage read failure falls back to device detection, and saves nothing', () => {
    expect(resolveLanguage({ saved: failed, legacy: failed, deviceLocales: ['fr-FR'], offered: ALL })).toEqual({
      language: 'fr',
      save: null,
      from: 'device',
    });
  });

  it('a failed read of the new key never lets the legacy value overwrite it', () => {
    expect(resolveLanguage({ saved: failed, legacy: stored('tur'), deviceLocales: [], offered: ALL })).toEqual({
      language: 'tr',
      save: null,
      from: 'legacy',
    });
  });

  it('nothing at all gives English', () => {
    expect(resolveLanguage({ saved: none, legacy: none, deviceLocales: [], offered: ['en'] })).toEqual({
      language: 'en',
      save: null,
      from: 'default',
    });
  });
});
