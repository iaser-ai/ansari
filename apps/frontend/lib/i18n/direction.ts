/**
 * The interface's direction on native (#499). The platform mirrors the
 * layout (`I18nManager`), but only from the next start: `forceRTL` is read
 * when the app's JavaScript starts, so a change of direction needs a reload.
 *
 * The app, not the device, decides: app.json declares expo-localization
 * with `supportsRTL: false`, so `allowRTL` is off and a device set to Arabic
 * cannot flip the layout while Arabic is not offered. `forceRTL` overrides
 * `allowRTL`. (expo-localization applies its defaults once, on the very
 * first start, and then leaves the direction to these calls.)
 *
 * `direction.web.ts` is the web's: there the direction is live.
 */
import { I18nManager } from 'react-native';
import { useSyncExternalStore } from 'react';
import type { Direction } from './flip';
import { directionOf } from './languages';
import { clearDirectionReload, directionReloadTried, markDirectionReload } from './store';

/** The direction the layout is mirrored in right now, fixed for this run of the JavaScript. */
export function layoutDirection(): Direction {
  const rtl =
    typeof I18nManager.isRTL === 'boolean'
      ? I18nManager.isRTL
      : Boolean(I18nManager.getConstants?.().isRTL);
  return rtl ? 'rtl' : 'ltr';
}

/** A language's direction (`languages.ts`). */
export const languageDirection = (code: string): Direction => directionOf(code);

/** Whether showing `code` needs the app to restart: its direction is not the layout's. */
export function needsRestart(code: string): boolean {
  return languageDirection(code) !== layoutDirection();
}

/**
 * Set the next start's direction and restart into it. Resolves
 * `'next-launch'` when the restart is unavailable or fails (a build without
 * an update runtime): the direction is set, so the next start is right.
 * When the restart happens this never resolves.
 */
export async function restartInDirection(dir: Direction): Promise<'next-launch'> {
  I18nManager.forceRTL(dir === 'rtl');
  try {
    const Updates = await import('expo-updates');
    await Updates.reloadAsync();
  } catch {
    // Fall through: the caller says it applies next time.
  }
  return 'next-launch';
}

/**
 * Cold-start reconciliation, behind the splash (`boot.ts`). The language
 * resolved for this start may want the other direction from the one the
 * layout came up in: on a first launch, a legacy `ac-language` migrated to
 * an RTL language, a choice saved when its restart then failed, or a
 * reinstall where the OS kept the old flag. Then the app restarts itself
 * into that direction ONCE, guarded by a flag in storage so it cannot
 * loop. If the direction still differs after that (no restart available,
 * or it did not take), the app shows `fallbackFor(layout)` instead: a
 * language whose direction matches the layout. `forceRTL` is set either
 * way, so the next start is right.
 *
 * Returns the language to show. Text and direction never disagree, with
 * one exception: a layout with no language of its direction to show. A
 * production build that finds the mirrored flag left by an earlier preview
 * build (where Arabic was a draft) has no right-to-left language it may
 * select, so if its one restart is unavailable or already tried, it shows
 * English in a mirrored layout for that run. `forceRTL(false)` is set all the
 * same, so the next start is left to right. Showing a draft to fill the gap
 * would be worse; the case needs a preview install replaced by a production
 * one, which store builds do not do.
 */
export async function reconcileDirection(
  language: string,
  fallbackFor: (layout: Direction) => string,
): Promise<string> {
  const want = languageDirection(language);
  const layout = layoutDirection();
  if (want === layout) {
    await clearDirectionReload();
    return language;
  }
  if (!(await directionReloadTried()) && (await markDirectionReload())) {
    await restartInDirection(want);
  } else {
    I18nManager.forceRTL(want === 'rtl');
  }
  return fallbackFor(layout);
}

/** Nothing to apply on native: the direction follows the layout, set at start. */
export function applyDocumentLanguage(): void {}

const never = () => () => {};

/**
 * The direction the explicit flips (`./flip.ts`) follow: the layout's. On
 * native it changes only with a restart, so it never re-renders.
 */
export function useInterfaceDirection(): Direction {
  return useSyncExternalStore(never, layoutDirection, layoutDirection);
}
