import { useSyncExternalStore } from 'react';

/**
 * Whether the language selector is up (#499). A module store, like the
 * sign-in sheet's: the sheet is mounted once by the root layout and raised
 * from the rail's footer.
 */

let open = false;
const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const getSnapshot = () => open;

function publish(next: boolean) {
  if (next === open) return;
  open = next;
  for (const listener of listeners) listener();
}

export function openLanguageSheet() {
  publish(true);
}

export function closeLanguageSheet() {
  publish(false);
}

export const isLanguageSheetOpen = () => open;

export function useLanguageSheet(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
