import { useSyncExternalStore } from 'react';
import { settleSidebarDrawer } from '@/hooks/useSidebarDrawer';
import { askAppCheck, type Verdict } from '@/lib/app-check/check';
import { putAwayQuestion } from '@/lib/askGate';
import { takeResetToken } from '@/lib/auth/reset-token';
import { closeAuthSheet } from '@/lib/authSheet';
import { closeLanguageSheet } from '@/lib/languageSheet';
import { closeMessageActions } from '@/lib/messageActions';
import { clearToasts } from '@/lib/toast';

/**
 * What the last answered check said (#530). A module store, like the
 * toasts': the gate and the notice stand in different parts of the tree.
 *
 * Only an answer changes it. A failed check leaves everything as it is, so
 * it never puts a screen up, and it never takes one down either: an API
 * being worked on is likely to stop answering. Nothing is saved, so a fresh
 * start always begins with the app.
 */

export type Blocking = 'maintenance' | 'update-required';

export type AppCheckState = {
  /** The screen that stands in place of the app, or null for the app. */
  blocking: Blocking | null;
  /** Whether to offer an update that is not required. */
  offerUpdate: boolean;
};

const START: AppCheckState = { blocking: null, offerUpdate: false };

let state = START;
let running: AbortController | null = null;
/**
 * When the last check went out, whoever asked, or came back if it got no
 * verdict: a refusal's wait runs from the refusal. The web spaces its own by it.
 */
let askedAt: number | null = null;
/** For this start of the app: an offer declined is not made again. */
let declined = false;
const listeners = new Set<() => void>();
const blockedListeners = new Set<() => void>();

function publish(next: AppCheckState) {
  if (next.blocking === state.blocking && next.offerUpdate === state.offerUpdate) return;
  state = next;
  for (const listener of listeners) listener();
}

export function subscribeAppCheck(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const getAppCheckState = () => state;
export const lastAskedAt = () => askedAt;

export function useAppCheckState(): AppCheckState {
  return useSyncExternalStore(subscribeAppCheck, getAppCheckState, getAppCheckState);
}

/**
 * Called once each time a blocking screen takes the app's place, BEFORE the
 * app unmounts: the moment to drop anything held outside the tree that would
 * otherwise still be sent. Not called on later checks, nor when one blocking
 * screen gives way to another.
 */
export function onAppBlocked(listener: () => void): () => void {
  blockedListeners.add(listener);
  return () => {
    blockedListeners.delete(listener);
  };
}

/**
 * What keeps its state outside the tree and is drawn inside it: left alone, it
 * would come back with the app. Not the share sheet, whose host on the chat
 * screen closes it on unmount (`hostShareSheet`).
 */
const PUT_AWAY: (() => void)[] = [
  putAwayQuestion,
  closeAuthSheet,
  closeLanguageSheet,
  closeMessageActions,
  // Not `closeSidebarDrawer`: a swipe abandoned halfway is "closed" already, with the panel partly out.
  () => settleSidebarDrawer(false, 0),
  clearToasts,
  // A password reset link whose page had not taken it yet: the app comes back at home, without that page.
  takeResetToken,
];

function runAll(listeners: Iterable<() => void>) {
  for (const run of listeners) {
    try {
      run();
    } catch (error) {
      // One that fails must not hold back the others, the screen, or "Try again".
      console.warn('app-check: a takeover listener failed', error instanceof Error ? error.name : 'unknown');
    }
  }
}

function apply(verdict: Verdict) {
  const blocking = verdict === 'maintenance' || verdict === 'update-required' ? verdict : null;
  if (blocking && !state.blocking) runAll([...PUT_AWAY, ...blockedListeners]);
  // Again before the app is back: a timer or a request it left behind may have
  // opened one of these meanwhile, as the side menu does once it has closed.
  if (!blocking && state.blocking) runAll(PUT_AWAY);
  publish({ blocking, offerUpdate: verdict === 'update-available' && !declined });
}

/** Ask now. A check still running is given up, so an older answer never lands on a newer one. */
export async function runAppCheck(): Promise<void> {
  running?.abort();
  const own = new AbortController();
  running = own;
  askedAt = Date.now();
  const verdict = await askAppCheck(own.signal);
  if (running !== own) return;
  running = null;
  if (verdict === null) askedAt = Date.now();
  if (verdict) apply(verdict);
}

export function declineUpdate() {
  declined = true;
  publish({ ...state, offerUpdate: false });
}

/** Back to a fresh start. Used in tests. */
export function resetAppCheck() {
  running?.abort();
  running = null;
  askedAt = null;
  declined = false;
  blockedListeners.clear();
  publish(START);
}
