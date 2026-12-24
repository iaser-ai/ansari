import { useSyncExternalStore } from 'react';

/**
 * What the share sheet is being asked to share (#319).
 *
 * A module store, like the message actions: Share is pressed on an answer
 * deep inside a virtualized thread, or in the hold menu the root layout
 * owns, and one sheet on the chat screen answers both.
 *
 * It also holds what is waiting for a sheet to finish leaving, because a
 * phone cannot be asked to raise one thing over another on its way out:
 * the share sheet behind the hold menu, or the system's own panel behind
 * the share sheet. Both wait here rather than in a component so that
 * `closeShareSheet`, called from anywhere at any moment, drops them too:
 * once it has been called nothing opens, and nothing is shared.
 */

export type ShareTarget = {
  /** Whose words `text` holds: the choice to share them says which. */
  kind: 'answer' | 'question';
  /** The words themselves, with their sources. */
  text: string;
  /** The conversation a link would open. */
  threadId: string;
};

let target: ShareTarget | null = null;
let queued: ShareTarget | null = null;
let afterExit: (() => void) | null = null;
/** The conversations on screen with a sheet to show, one entry per sheet. */
const hosts = new Set<{ threadId: string }>();
const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const getSnapshot = () => target;

function publish(next: ShareTarget | null) {
  if (next === target) return;
  target = next;
  for (const listener of listeners) listener();
}

/**
 * A conversation's sheet is on screen. Call the result when it goes: it
 * takes whatever was open or waiting with it.
 */
export function hostShareSheet(threadId: string): () => void {
  const host = { threadId };
  hosts.add(host);
  return () => {
    hosts.delete(host);
    closeShareSheet();
  };
}

/**
 * Ignored when the conversation is no longer on screen. The hold menu
 * outlives the screen it was raised from, and a request kept for a sheet
 * that is gone would open on the next conversation to be shown.
 */
export function openShareSheet(next: ShareTarget) {
  queued = null;
  afterExit = null;
  if (![...hosts].some((host) => host.threadId === next.threadId)) return;
  // A new object each time, so that a second Share of the same answer is
  // a new request and never finds the last one's link.
  publish({ ...next });
}

/** Open the sheet once the one on screen has left: see `openQueuedShareSheet`. */
export function queueShareSheet(next: ShareTarget) {
  queued = next;
}

/** The sheet that was in the way has left. */
export function openQueuedShareSheet() {
  if (queued) openShareSheet(queued);
}

/** Put the sheet away, and drop whatever was waiting to open or to run. */
export function closeShareSheet() {
  queued = null;
  afterExit = null;
  publish(null);
}

/** Put the sheet away and run `action` once it has left, unless it is closed again first. */
export function leaveShareSheet(action: () => void) {
  closeShareSheet();
  afterExit = action;
}

/** The share sheet has left, and its modal with it. */
export function shareSheetExited() {
  const action = afterExit;
  afterExit = null;
  action?.();
}

/** Whether `request` is still the one on show: false from the moment its sheet is put away. */
export function isShareOpen(request: ShareTarget): boolean {
  return target === request;
}

/** What this conversation's sheet is being asked to share, or nothing while it is put away. */
export function useShareSheet(threadId: string): ShareTarget | null {
  const asked = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return asked?.threadId === threadId ? asked : null;
}
