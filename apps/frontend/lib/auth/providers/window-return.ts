/**
 * When to stop waiting for a provider window that reports nothing (#532).
 *
 * Google tells the page that its button was clicked, never that its window
 * was cancelled, closed or blocked. The window itself cannot be watched:
 * Chrome reports it `closed` while it is still on screen. What the page can
 * see is itself: it loses focus, or on a phone is hidden, while the person is
 * in Google's window, and gets that back when they return. Once the page has
 * been hidden, being visible again is enough: Safari on an iPhone does not
 * report focus after a change of tab until the page is touched, and a first
 * touch must not land on a locked sheet.
 *
 * - `returned`: the page was left and has been back for `RETURN_SETTLE_MS`.
 *   Google's window may still be open, which cannot be told apart.
 * - `not-opened`: the page was never left within `NEVER_LEFT_MS` (a blocked
 *   window).
 * - `limit`: `WAIT_LIMIT_MS` passed, whatever was seen.
 *
 * Time is read from the clock, not counted in ticks: a phone pauses timers
 * in a hidden page.
 */
export type WaitEnd = 'returned' | 'not-opened' | 'limit';

export const RETURN_SETTLE_MS = 1000;
export const NEVER_LEFT_MS = 2000;
export const WAIT_LIMIT_MS = 60_000;

const TICK_MS = 200;
/**
 * A gap between ticks this long means the page was suspended, so it was left.
 * A very slow page can look the same: a blocked window then ends as `returned`,
 * without its line of text, and the sheet is freed all the same.
 */
const SUSPENDED_MS = 1500;

/** Watches from now; calls `onEnd` once. Returns a function that stops it. */
export function watchReturn(onEnd: (end: WaitEnd) => void): () => void {
  const started = Date.now();
  let lastTick = started;
  let wasHidden = document.visibilityState === 'hidden';
  let left = wasHidden;
  let backSince: number | null = null;

  const stop = () => {
    clearInterval(timer);
    document.removeEventListener('visibilitychange', check);
  };
  const end = (reason: WaitEnd) => {
    stop();
    onEnd(reason);
  };
  function check() {
    const now = Date.now();
    if (now - lastTick >= SUSPENDED_MS) left = true;
    lastTick = now;
    if (now - started >= WAIT_LIMIT_MS) return end('limit');
    const hidden = document.visibilityState === 'hidden';
    if (hidden) wasHidden = true;
    if (hidden || (!wasHidden && !document.hasFocus())) {
      left = true;
      backSince = null;
      return;
    }
    if (!left) {
      if (now - started >= NEVER_LEFT_MS) end('not-opened');
      return;
    }
    backSince ??= now;
    if (now - backSince >= RETURN_SETTLE_MS) end('returned');
  }

  const timer = setInterval(check, TICK_MS);
  // A phone can hide the page, and pause its timers, before the first tick.
  document.addEventListener('visibilitychange', check);
  return stop;
}
