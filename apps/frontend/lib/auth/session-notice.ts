import { Platform } from 'react-native';

import { sha256Hex } from '@/lib/auth/crypto';

/**
 * The sessions that ended in this browser, for its other tabs (#535): one short
 * list in `localStorage`. A tab that holds one of them signs itself out, and no
 * tab takes one up from storage again.
 *
 * A session is named by the SHA-256 of its token, whole, and never by the token.
 * (This is not the few characters in `store.ts`, which say whether the parts of
 * one record belong together.) Without a digest, on a plain-http page, there is
 * no notice, and the other tab finds out at its next refresh. A phone has no
 * tabs: there the list is always empty.
 */

export const NOTICE_KEY = 'ansari.endedSessions';
const KEPT = 20;

/** `out`: logged out or deleted, by a person. `dead`: apps/auth no longer knew it. */
export type HowEnded = 'out' | 'dead';
export type EndedSession = { hash: string; how: HowEnded };

const isWeb = Platform.OS === 'web';

function isEnded(one: unknown): one is EndedSession {
  const { hash, how } = (one ?? {}) as Partial<EndedSession>;
  return typeof hash === 'string' && (how === 'out' || how === 'dead');
}

function parse(raw: string | null): EndedSession[] {
  try {
    const list: unknown = raw && JSON.parse(raw);
    return Array.isArray(list) ? list.filter(isEnded) : [];
  } catch {
    return [];
  }
}

function readList(): EndedSession[] {
  if (!isWeb) return [];
  try {
    return parse(globalThis.localStorage?.getItem(NOTICE_KEY) ?? null);
  } catch {
    return [];
  }
}

/**
 * Adds a session to the list. Called inside the step that clears it, under the
 * tabs' lock, so two tabs do not lose each other's. Never fails: the session is
 * ended here whether or not the others hear of it.
 */
export async function noteEnded(sessionToken: string, how: HowEnded): Promise<void> {
  if (!isWeb) return;
  const digest = await sha256Hex(sessionToken);
  if (digest.kind !== 'digest') return;
  // The one write a step that was given up still makes: the session did end here,
  // the notice only signs out tabs that hold that same one, and without it another
  // tab would go on with a logged-out session until its next refresh.
  // From here on in one turn, for a browser without the lock.
  const list = readList();
  const known = list.find((one) => one.hash === digest.hex);
  const others = list.filter((one) => one !== known);
  // A log-out is a person's word, and stays whatever else is found out later.
  const entry: EndedSession = { hash: digest.hex, how: known?.how === 'out' ? 'out' : how };
  try {
    globalThis.localStorage?.setItem(NOTICE_KEY, JSON.stringify([...others, entry].slice(-KEPT)));
  } catch {
    // No room, or no storage: the other tabs find out at their next refresh.
  }
}

/**
 * How a session ended, or null when no tab has said that it did. The list is
 * read again after the digest, so nothing is awaited between the last look and
 * the answer. With nothing to compare there is no digest.
 */
export async function howEnded(sessionToken: string, list: () => EndedSession[] = readList): Promise<HowEnded | null> {
  if (list().length === 0) return null;
  const digest = await sha256Hex(sessionToken);
  if (digest.kind !== 'digest') return null;
  return list().find((one) => one.hash === digest.hex)?.how ?? null;
}

/**
 * Calls `listener` when another tab has ended a session, and when this tab comes
 * back to the front, where it may have missed that. The argument answers how a
 * session ended. Returns the way to stop.
 */
export function onSessionsEnded(listener: (how: (sessionToken: string) => Promise<HowEnded | null>) => void) {
  if (!isWeb || typeof window === 'undefined') return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.key !== NOTICE_KEY) return;
    // The event's own value: by now the entry may have changed again.
    const list = parse(event.newValue);
    if (list.length > 0) listener((token) => howEnded(token, () => list));
  };
  const onFront = () => {
    if (document.visibilityState === 'visible') listener((token) => howEnded(token));
  };
  window.addEventListener('storage', onStorage);
  // A page brought back whole by the Back button may give only the second.
  document.addEventListener('visibilitychange', onFront);
  window.addEventListener('pageshow', onFront);
  return () => {
    window.removeEventListener('storage', onStorage);
    document.removeEventListener('visibilitychange', onFront);
    window.removeEventListener('pageshow', onFront);
  };
}
