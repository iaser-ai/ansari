/**
 * The language in force at start (#499), resolved behind the root layout's
 * splash/font gate so the first render is already in it: text and
 * direction never disagree on screen.
 *
 * Never throws. Whatever cannot be read (storage, the device, the update
 * channel) falls through to the next step, and at worst the app starts in
 * English.
 */
import { i18n, registerDrafts } from './index';
import { deviceLanguages } from './device';
import { readDraftSwitch } from './drafts';
import { directionOf, offeredLanguages, selectableLanguages, setDraftsShown } from './languages';
import { reconcileDirection } from './direction';
import { resolveLanguage, type Resolution } from './resolve';
import { readStoredLanguages, saveLanguage } from './store';

/** The language to show in a layout of this direction: English for LTR, else the first selectable that matches. */
function matchingLayout(layout: 'ltr' | 'rtl'): string {
  if (layout === 'ltr') return 'en';
  return selectableLanguages().find((language) => directionOf(language.code) === 'rtl')?.code ?? 'en';
}

export async function bootLanguage(): Promise<Resolution | null> {
  try {
    const [stored, device, drafts] = await Promise.all([
      readStoredLanguages(),
      deviceLanguages(),
      readDraftSwitch(),
    ]);
    setDraftsShown(drafts);
    // Drafts are registered only where they may be shown (`index.ts`).
    if (drafts) registerDrafts();
    const resolution = resolveLanguage({
      ...stored,
      deviceLocales: device,
      offered: offeredLanguages().map((language) => language.code),
      selectable: selectableLanguages().map((language) => language.code),
    });
    if (resolution.save !== null) await saveLanguage(resolution.save);
    // Native: a language of the other direction from the layout's restarts
    // the app once, or else shows one that matches (`direction.ts`).
    const shown = await reconcileDirection(resolution.language, matchingLayout);
    if (i18n.language !== shown) await i18n.changeLanguage(shown);
    return shown === resolution.language ? resolution : { ...resolution, language: shown };
  } catch {
    return null;
  }
}
