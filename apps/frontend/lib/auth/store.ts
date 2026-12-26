import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';

import { GUEST_FIRST_NAME, GUEST_LAST_NAME } from '@/lib/auth/guest';
import { sha256Hex } from '@/lib/auth/crypto';
import { StorageUnavailableError } from '@/lib/auth/errors';

/**
 * Persistent storage for the session's credentials (tokens, and the device's
 * guest email + password).
 *
 * - Native (iOS/Android): `expo-secure-store` (Keychain / Keystore).
 * - Web: `localStorage`. SecureStore is unavailable on web, and localStorage is
 *   reachable by any script that runs on the page (XSS). This was written for
 *   the prototype; it is product code since #262 and the web storage of
 *   tokens and the guest password is a KNOWN GAP, tracked in #264. Do not
 *   extend the pattern to new secrets.
 *
 * Tokens are never logged. The apps/api JWT (`accessToken`) and the apps/auth
 * session token are stored under separate keys (a single JSON blob of both can
 * exceed SecureStore's per-item size cap on Android); the display name is a
 * tiny JSON blob, which also says whether the three belong together (`check`).
 *
 * The session's three functions are called by `lib/auth/session-storage.ts`
 * alone (`tests/session-writes.test.ts`): it knows whose session may be written
 * over. Nothing is removed by a read, but for the upgrade named in `loadSession`.
 */

const ACCESS_KEY = 'ansari.accessToken';
// The apps/auth session token: the bearer for `/token` and sign-out.
const SESSION_KEY = 'ansari.sessionToken';
// The legacy apps/api refresh token (before the apps/auth cutover). Never read:
// it means nothing to apps/auth, so a device holding one starts over (signed
// out, or its stored guest if it has one). Deleted whenever the session is cleared, and on the
// first load that finds no apps/auth session (the upgrade path).
const LEGACY_REFRESH_KEY = 'ansari.refreshToken';
const NAME_KEY = 'ansari.userName';
// Guest email+password persist ACROSS logout (unlike the session keys above) so a
// device reuses its one guest account instead of making another.
const GUEST_KEY = 'ansari.guestCredentials';

const isWeb = Platform.OS === 'web';

async function getItem(key: string): Promise<string | null> {
  if (isWeb) {
    try {
      return globalThis.localStorage?.getItem(key) ?? null;
    } catch {
      return null;
    }
  }
  return onDevice(() => SecureStore.getItemAsync(key));
}

/**
 * The phone's secure storage, whose own failures carry the platform's text.
 * What a person is shown is always the fixed storage message.
 */
async function onDevice<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch {
    throw new StorageUnavailableError();
  }
}

async function setItem(key: string, value: string): Promise<void> {
  if (isWeb) {
    // Loud failure: a write that silently fails would let a login "succeed"
    // without persisting, so the next cold start is unexpectedly signed out.
    // Quota and security errors, and a missing localStorage, all reach the
    // caller (saveSession / saveGuestCredentials) as the one storage error.
    try {
      if (!globalThis.localStorage) throw new StorageUnavailableError();
      globalThis.localStorage.setItem(key, value);
    } catch {
      throw new StorageUnavailableError();
    }
    return;
  }
  await onDevice(() => SecureStore.setItemAsync(key, value));
}

async function deleteItem(key: string): Promise<void> {
  if (isWeb) {
    try {
      globalThis.localStorage?.removeItem(key);
    } catch {
      // ignore
    }
    return;
  }
  await onDevice(() => SecureStore.deleteItemAsync(key));
}

export interface StoredSession {
  /**
   * The apps/api JWT. Null when the stored one could not be used (an interrupted
   * save of a refresh): one is minted from the session before anything is sent.
   */
  accessToken: string | null;
  /** The apps/auth session token. */
  sessionToken: string;
  firstName: string;
  lastName: string;
  /**
   * True for a guest session (see `context.tsx` /
   * `lib/auth/guest`). The UI shows the "sign in" upsell rather than a
   * "log out" affordance for a guest. On load, the guest registration name
   * (`GUEST_FIRST_NAME`/`GUEST_LAST_NAME` in `lib/auth/guest`) also marks a
   * guest whatever the stored flag says — absent (pre-field blobs, #208) or a
   * stale literal `false` (#253) — since every guest account carries that
   * name and a real account almost never will.
   */
  isGuest: boolean;
}

/** The browser's storage. A missing one, or one that throws, is a failure and not "nothing stored". */
function onWeb<T>(work: (storage: Storage) => T): T {
  try {
    if (!globalThis.localStorage) throw new StorageUnavailableError();
    return work(globalThis.localStorage);
  } catch {
    throw new StorageUnavailableError();
  }
}

/** The session's three entries, as they stand in storage. */
interface Entries {
  name: string | null;
  jwt: string | null;
  session: string | null;
}

const readWeb = (storage: Storage): Entries => ({
  name: storage.getItem(NAME_KEY),
  jwt: storage.getItem(ACCESS_KEY),
  session: storage.getItem(SESSION_KEY),
});

async function readEntries(): Promise<Entries> {
  if (isWeb) return onWeb(readWeb);
  const [name, jwt, session] = await Promise.all([getItem(NAME_KEY), getItem(ACCESS_KEY), getItem(SESSION_KEY)]);
  return { name, jwt, session };
}

/**
 * What the last read of the session found, for `ifUnchanged`. In a browser only,
 * and empty once it was cleared: no token is kept here after a log-out.
 */
let lastRead: Entries | null = null;
export const lastReadForTests = () => lastRead;

export interface WriteOptions {
  /**
   * Write only if the session's entries are still what the last read found,
   * looked at in the same turn as the write. It is for a browser without a lock
   * between tabs, where it is the best there is. A phone has no other writer.
   */
  ifUnchanged?: boolean;
  /**
   * False once the step this belongs to has been given up on: no write is begun
   * after that. A phone writes in two rounds, and is asked again before the
   * second, so what is left is no whole session.
   */
  wanted?: () => boolean;
}

/** `changed`: another tab has written since the last read, so nothing was done. */
export type WriteResult = 'changed' | void;

function changedSinceRead(storage: Storage, options?: WriteOptions): boolean {
  if (!options?.ifUnchanged || !lastRead) return false;
  const now = readWeb(storage);
  return now.name !== lastRead.name || now.jwt !== lastRead.jwt || now.session !== lastRead.session;
}

/**
 * Whether the three entries are one record (#535): a few characters of each
 * token's SHA-256, kept beside the tokens in the name entry. It is no secret and
 * protects nothing from a reader of the storage. It never leaves this file. (It
 * is not the hash that names an ENDED session to other tabs.)
 */
type Check = { session: string; jwt: string } | 'unavailable';
const CHECK_LENGTH = 16;

async function checkOf(session: string, jwt: string | null): Promise<Check> {
  const [one, other] = await Promise.all([sha256Hex(session), sha256Hex(jwt ?? '')]);
  if (one.kind !== 'digest' || other.kind !== 'digest') return 'unavailable';
  return { session: one.hex.slice(0, CHECK_LENGTH), jwt: other.hex.slice(0, CHECK_LENGTH) };
}

interface NameEntry {
  firstName?: string;
  lastName?: string;
  isGuest?: boolean;
  /** Absent in a record saved before #535, or by an older build after a rollback. */
  check?: Check;
}

function parseName(raw: string | null): NameEntry | null {
  try {
    const parsed: unknown = raw && JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * The stored session, or null when there is none that is whole. Parts of two
 * sessions are none. When only the JWT is not the record's, the session is
 * given without one, so an interrupted save of a refresh signs nobody out.
 */
export async function loadSession(options?: Pick<WriteOptions, 'wanted'>): Promise<StoredSession | null> {
  const entries = await readEntries();
  if (isWeb) lastRead = entries;
  const { session: sessionToken, jwt } = entries;
  if (!sessionToken) {
    // The upgrade across the apps/auth cutover: the legacy apps/api refresh
    // token is still a live credential, and this path never reaches a sign-out,
    // so the old pair is deleted now. The one thing a read removes.
    const legacy = isWeb ? onWeb((web) => web.getItem(LEGACY_REFRESH_KEY)) : await getItem(LEGACY_REFRESH_KEY);
    if (legacy) await clearSession({ ...options, ifUnchanged: true });
    return null;
  }
  // Every version has always written the name with the tokens.
  const name = parseName(entries.name);
  if (!name) return null;
  let accessToken = jwt || null;
  if (name.check === undefined) {
    if (!accessToken) return null;
  } else {
    const found = await checkOf(sessionToken, accessToken);
    if (found === 'unavailable' || name.check === 'unavailable') {
      // Nothing says whether these belong together. A phone writes them one by one
      // and may be cut short, so there it is no session: signed out is the safe answer.
      if (!isWeb) return null;
      if (found !== name.check || !accessToken) return null;
    } else {
      if (found.session !== name.check?.session) return null;
      if (found.jwt !== name.check.jwt) accessToken = null;
    }
  }
  const firstName = name.firstName ?? '';
  const lastName = name.lastName ?? '';
  // The guest registration name is authoritative, not merely a fallback
  // for a missing key: a stale blob can carry a literal `isGuest: false`
  // (#253), which `??` would keep. A real account registered as exactly
  // "Welcome Guest" would read as a guest; we accept that edge case.
  const isGuest = name.isGuest === true || (firstName === GUEST_FIRST_NAME && lastName === GUEST_LAST_NAME);
  return { accessToken, sessionToken, firstName, lastName, isGuest };
}

/** Waits for all of them, also when one fails, so no write is still on its way afterwards. */
async function allOf(writes: Promise<void>[]): Promise<void> {
  const failed = (await Promise.allSettled(writes)).find((write) => write.status === 'rejected');
  if (failed) throw failed.reason;
}

/**
 * The name entry goes first: until both tokens have followed it, what is stored
 * is not whole, and never reads as a mixture of two sessions.
 */
export async function saveSession(session: StoredSession, options?: WriteOptions): Promise<WriteResult> {
  const { accessToken, sessionToken, firstName, lastName, isGuest } = session;
  const check = await checkOf(sessionToken, accessToken);
  if (options?.wanted?.() === false) return;
  const name = JSON.stringify({ firstName, lastName, isGuest, check } satisfies NameEntry);
  if (isWeb) {
    // One turn, with nothing awaited between the look and the writes.
    return onWeb((storage) => {
      if (changedSinceRead(storage, options)) return 'changed';
      try {
        storage.setItem(NAME_KEY, name);
        if (accessToken) storage.setItem(ACCESS_KEY, accessToken);
        else storage.removeItem(ACCESS_KEY);
        storage.setItem(SESSION_KEY, sessionToken);
      } catch (error) {
        // Full in the middle of it. Without a check nothing would show the mixture,
        // so it is made no session. With one, a refresh keeps its person signed in.
        if (check === 'unavailable') storage.removeItem(SESSION_KEY);
        throw error;
      }
    });
  }
  await setItem(NAME_KEY, name);
  if (options?.wanted?.() === false) return;
  await allOf([
    accessToken ? setItem(ACCESS_KEY, accessToken) : deleteItem(ACCESS_KEY),
    setItem(SESSION_KEY, sessionToken),
  ]);
}

/**
 * Does NOT touch the guest credentials: the next question asked with nobody
 * signed in must return to the SAME guest account. The session token goes
 * first, so what is left of an interrupted clear is no session.
 */
export async function clearSession(options?: WriteOptions): Promise<WriteResult> {
  if (options?.wanted?.() === false) return;
  if (isWeb) {
    return onWeb((storage) => {
      if (changedSinceRead(storage, options)) return 'changed';
      for (const key of [SESSION_KEY, ACCESS_KEY, LEGACY_REFRESH_KEY, NAME_KEY]) storage.removeItem(key);
      lastRead = { name: null, jwt: null, session: null };
    });
  }
  const session = deleteItem(SESSION_KEY);
  await session.catch(() => {});
  if (options?.wanted?.() === false) return session;
  await allOf([session, deleteItem(ACCESS_KEY), deleteItem(LEGACY_REFRESH_KEY), deleteItem(NAME_KEY)]);
}

export interface GuestCredentials {
  email: string;
  password: string;
}

function parseGuest(raw: string | null): GuestCredentials | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<GuestCredentials>;
    if (parsed.email && parsed.password) {
      return { email: parsed.email, password: parsed.password };
    }
  } catch {
    // corrupt blob → treat as absent: the next "I agree" makes a new guest
  }
  return null;
}

export async function loadGuestCredentials(): Promise<GuestCredentials | null> {
  return parseGuest(await getItem(GUEST_KEY));
}

/**
 * Never over a guest that another tab has saved (#567): looked at in the same
 * turn as the write. For a browser without a lock that is the best there is, and
 * no guarantee. A phone has no other writer.
 */
export async function saveGuestCredentials(credentials: GuestCredentials): Promise<WriteResult> {
  const value = JSON.stringify(credentials);
  if (!isWeb) return setItem(GUEST_KEY, value);
  return onWeb((storage) => {
    if (parseGuest(storage.getItem(GUEST_KEY))) return 'changed';
    storage.setItem(GUEST_KEY, value);
  });
}

export async function clearGuestCredentials(): Promise<void> {
  await deleteItem(GUEST_KEY);
}
