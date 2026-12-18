/**
 * The interface's direction on the web (#499). It is live: a language
 * change sets `<html lang dir>` at once, and the app's root element carries
 * the same `dir`/`lang` (react-native-web resolves logical styles from the
 * nearest element that has them, see `app/_layout.tsx`). No restart ever.
 *
 * Before the first paint, `public/index.html` has already set `<html>` from
 * the saved choice, so a right-to-left reader never sees a left-to-right
 * frame.
 */
import { useLanguage, i18n } from './index';
import type { Direction } from './flip';
import { directionOf } from './languages';

/** A language's direction (`languages.ts`). */
export const languageDirection = (code: string): Direction => directionOf(code);

/** The interface language's direction: on the web the layout follows it live. */
export function layoutDirection(): Direction {
  return languageDirection(i18n.language);
}

/** Never: the web switches direction in place. */
export function needsRestart(_code: string): boolean {
  return false;
}

export async function restartInDirection(_dir: Direction): Promise<'next-launch'> {
  return 'next-launch';
}

/** Nothing to reconcile: the web shows any language in its own direction at once. */
export async function reconcileDirection(
  language: string,
  _fallbackFor: (layout: Direction) => string,
): Promise<string> {
  return language;
}

/** `<html lang dir>` for the language in force. */
export function applyDocumentLanguage(): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.lang = i18n.language;
  root.dir = languageDirection(i18n.language);
}

/** The interface direction; re-renders when the language changes. */
export function useInterfaceDirection(): Direction {
  return languageDirection(useLanguage());
}
