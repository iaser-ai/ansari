/**
 * A language chosen in the selector (#499). The choice applies at once and
 * is saved on the device; a save that fails still applies for the session.
 *
 * Phase 5 lists left-to-right languages only. A choice that changes the
 * interface's direction (and the reload it needs on native) arrives with
 * the first right-to-left language.
 */
import { i18n } from './index';
import { hasCatalogue } from './languages';
import { saveLanguage } from './store';

export type ChooseResult = { applied: false } | { applied: true; saved: boolean };

export async function chooseLanguage(code: string): Promise<ChooseResult> {
  if (!hasCatalogue(code)) return { applied: false };
  if (i18n.language !== code) await i18n.changeLanguage(code);
  return { applied: true, saved: await saveLanguage(code) };
}
