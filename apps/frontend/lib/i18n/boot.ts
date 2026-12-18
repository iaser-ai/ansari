/**
 * The language in force at start (#499), resolved behind the root layout's
 * splash/font gate so the first render is already in it: text and
 * direction never disagree on screen.
 *
 * Never throws. Whatever cannot be read (storage, the device, the update
 * channel) falls through to the next step, and at worst the app starts in
 * English.
 */
import { i18n } from './index';
import { deviceLanguages } from './device';
import { readDraftSwitch } from './drafts';
import { offeredLanguages, selectableLanguages, setDraftsShown } from './languages';
import { resolveLanguage, type Resolution } from './resolve';
import { readStoredLanguages, saveLanguage } from './store';

export async function bootLanguage(): Promise<Resolution | null> {
  try {
    const [stored, device, drafts] = await Promise.all([
      readStoredLanguages(),
      deviceLanguages(),
      readDraftSwitch(),
    ]);
    setDraftsShown(drafts);
    const resolution = resolveLanguage({
      ...stored,
      deviceLocales: device,
      offered: offeredLanguages().map((language) => language.code),
      selectable: selectableLanguages().map((language) => language.code),
    });
    if (resolution.save !== null) await saveLanguage(resolution.save);
    if (i18n.language !== resolution.language) await i18n.changeLanguage(resolution.language);
    return resolution;
  } catch {
    return null;
  }
}
