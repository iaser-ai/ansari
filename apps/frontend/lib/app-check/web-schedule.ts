import { AppState } from 'react-native';
import { getAppCheckState, lastAskedAt, runAppCheck, subscribeAppCheck } from '@/lib/app-check/state';

/**
 * When a browser tab asks (#419): at page load, each time it is shown again,
 * and on a timer while it is visible. A tab can stay open for days without
 * ever being "returned to", which is why the phones need no such timer.
 *
 * Requests without a token share one allowance per address at the API, with
 * sign-in and registration, so a tab is sparing: nothing while hidden, and no
 * automatic ask within a minute of the last one, whoever asked it, counted from
 * its return if it failed. That minute is also the longest the API can tell a
 * refused caller to wait; its
 * `Retry-After` is not readable from another origin.
 */

export const WEB_INTERVAL_MS = 5 * 60_000;
export const WEB_GAP_MS = 60_000;
/** Under the screen: 60 to 90 seconds, drawn anew each time, so that tabs do not ask in step. */
export const WEB_MAINTENANCE_SPREAD_MS = 30_000;

const visible = () => AppState.currentState !== 'background';

/** A clock set back must not hold asks up, so a time in the future is not recent. */
function askedRecently(): boolean {
  const at = lastAskedAt();
  if (at === null) return false;
  const since = Date.now() - at;
  return since >= 0 && since < WEB_GAP_MS;
}

/** Starts asking, and returns what stops it. */
export function startWebAsking(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  const arm = () => {
    clearTimeout(timer);
    if (stopped || !visible()) return;
    const wait =
      getAppCheckState().blocking === 'maintenance'
        ? WEB_GAP_MS + Math.random() * WEB_MAINTENANCE_SPREAD_MS
        : WEB_INTERVAL_MS;
    timer = setTimeout(askOrWait, wait);
  };
  // Arms again even when the ask is held back: otherwise the tab would never ask again.
  const askOrWait = () => {
    // Again once it is back: a slow failure moves the minute, and a timer set before it would be held back.
    if (visible() && !askedRecently()) void runAppCheck().then(arm);
    arm();
  };

  askOrWait();
  const subscription = AppState.addEventListener('change', askOrWait);
  const unsubscribe = subscribeAppCheck(arm);
  return () => {
    stopped = true;
    clearTimeout(timer);
    subscription?.remove();
    unsubscribe();
  };
}
