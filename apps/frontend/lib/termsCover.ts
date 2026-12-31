import { useSyncExternalStore } from 'react';

/**
 * Whether the agreement step (#484) covers the app.
 *
 * A module store, like the sign-in sheet's: the step sets it, and what has to
 * keep out of the way reads it from elsewhere in the tree. `UnderCover` makes
 * the app unreachable, and `Sheet` neither presents nor stays up.
 */

let covered = false;
const listeners = new Set<() => void>();

export function subscribeToTermsCover(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const isTermsCovered = () => covered;

export function setTermsCovered(next: boolean) {
  if (next === covered) return;
  covered = next;
  for (const listener of listeners) listener();
}

export function useTermsCovered(): boolean {
  return useSyncExternalStore(subscribeToTermsCover, isTermsCovered, isTermsCovered);
}
