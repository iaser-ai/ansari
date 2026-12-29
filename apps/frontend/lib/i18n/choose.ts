/**
 * A language chosen in the selector (#499).
 *
 * A language of the interface's own direction applies at once and is saved
 * on the device; a save that fails still applies for the session.
 *
 * On native, a language of the other direction needs a restart (the
 * platform mirrors only from a start, `direction.ts`). Then, in order:
 *   1. refused while an answer is being written: the restart would cut it;
 *   2. the reader confirms ("Ansari will restart to switch to …"), or
 *      cancels and nothing changes;
 *   3. the choice is saved, and refused if the save fails: restarting
 *      would come back in the old language with the new direction;
 *   4. the next start's direction is set and the app restarts. If it
 *      cannot, the choice applies the next time Ansari is opened.
 * The app is never restarted without the reader's say.
 *
 * On the web the direction is live, so every choice applies at once.
 */
import { i18n } from './index';
import { isAnswerStreaming } from './busy';
import { languageDirection, needsRestart, restartInDirection } from './direction';
import { hasCatalogue } from './languages';
import { saveLanguage } from './store';

export type ChooseResult =
  | { applied: false; reason: 'unknown' | 'busy' | 'cancelled' | 'not-saved' }
  | { applied: true; saved: boolean }
  /** Saved, the direction set; the restart did not happen. Shown from the next start. */
  | { applied: false; reason: 'next-launch' };

export interface ChooseOptions {
  /** Ask the reader to confirm a restart. Resolves true to go ahead. */
  confirmRestart?: (code: string) => Promise<boolean>;
}

export async function chooseLanguage(code: string, { confirmRestart }: ChooseOptions = {}): Promise<ChooseResult> {
  if (!hasCatalogue(code)) return { applied: false, reason: 'unknown' };

  if (needsRestart(code)) {
    if (isAnswerStreaming()) return { applied: false, reason: 'busy' };
    if (!(await (confirmRestart?.(code) ?? Promise.resolve(false)))) return { applied: false, reason: 'cancelled' };
    // Asked again after the question: an answer may have started while it was open.
    if (isAnswerStreaming()) return { applied: false, reason: 'busy' };
    if (!(await saveLanguage(code))) return { applied: false, reason: 'not-saved' };
    await restartInDirection(languageDirection(code));
    return { applied: false, reason: 'next-launch' };
  }

  if (i18n.language !== code) await i18n.changeLanguage(code);
  return { applied: true, saved: await saveLanguage(code) };
}
