// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';

import { i18n } from './index';
import { applyDocumentLanguage, layoutDirection, needsRestart, reconcileDirection } from './direction.web';

/** The web's direction (#499): live, on <html>, never a restart. */
afterEach(async () => {
  await i18n.changeLanguage('en');
  applyDocumentLanguage();
});

describe('direction on the web', () => {
  it('sets <html lang dir> from the language in force, both ways', async () => {
    await i18n.changeLanguage('ar');
    applyDocumentLanguage();
    expect(document.documentElement.getAttribute('lang')).toBe('ar');
    expect(document.documentElement.getAttribute('dir')).toBe('rtl');
    expect(layoutDirection()).toBe('rtl');
    await i18n.changeLanguage('en');
    applyDocumentLanguage();
    expect(document.documentElement.getAttribute('lang')).toBe('en');
    expect(document.documentElement.getAttribute('dir')).toBe('ltr');
  });

  it('never needs a restart, and shows any language at start as resolved', async () => {
    expect(needsRestart('ar')).toBe(false);
    expect(await reconcileDirection('ar', () => 'en')).toBe('ar');
  });
});
