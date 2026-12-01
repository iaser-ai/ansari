/**
 * System-account registry (spec 4) — the single source of truth for the
 * non-registerable internal identities that own the threads of the keyed
 * endpoints (`v2/mcp-complete`, `v1/chat/completions`), plus the derivation of
 * one account per API client.
 *
 * These accounts are resolved by the durable `users.system_key` column, NOT by
 * email, so a look-alike that a user pre-registers (which has no `system_key`)
 * can never receive system-attributed threads/messages. The `@system.ansari.chat`
 * domain is reserved at sign-up by apps/auth (spec 300).
 */

import { isApiClientId } from '@ansari/types/attribution';

export const SYSTEM_EMAIL_DOMAIN = '@system.ansari.chat';

/**
 * `client` marks an account that belongs to one API client (#441, Amendment
 * A2): only such an account may appear in CLIENT_ACCOUNT_EXCEPTIONS.
 */
export const SYSTEM_ACCOUNTS = {
  'ai-skill': {
    email: 'ai-skill@system.ansari.chat',
    firstName: 'AI Skill',
    lastName: 'System User',
    client: false,
  },
  leaderboard: {
    email: 'leaderboard@system.ansari.chat',
    firstName: 'Leaderboard',
    lastName: 'System User',
    client: true,
  },
} as const;

export type SystemKey = keyof typeof SYSTEM_ACCOUNTS;

/** A system account as `getOrCreateSystemUser` provisions it. `source` is the row's `users.source`. */
export type SystemAccount = {
  systemKey: string;
  email: string;
  firstName: string;
  lastName: string;
  source: string;
};

/** The registry account for `systemKey`. */
export function registryAccount(systemKey: SystemKey): SystemAccount {
  const { email, firstName, lastName } = SYSTEM_ACCOUNTS[systemKey];
  return { systemKey, email, firstName, lastName, source: systemKey };
}

/**
 * The namespace of per-client system accounts (#441, Amendment A2). A derived
 * `system_key` is `client:<client id>` and its email `client-<client id>@…`.
 * A client id cannot contain `:` (isApiClientId allows `[a-z0-9._-]` only), so
 * no derived key can equal a registry key, and no registry key or email may
 * sit inside the namespace (tested).
 */
export const CLIENT_SYSTEM_KEY_PREFIX = 'client:';
export const CLIENT_SYSTEM_EMAIL_PREFIX = 'client-';

/**
 * The one exception to the derivation: client ids whose threads belong to a
 * registry account. The leaderboard's key carries client id `leaderboard` and
 * keeps writing under the account that owns the leaderboard's history. Only
 * registry accounts marked `client` may be named here (tested).
 */
export const CLIENT_ACCOUNT_EXCEPTIONS: Readonly<Record<string, SystemKey>> = { leaderboard: 'leaderboard' };

/**
 * The system account that owns the threads of the API client `clientId`: one
 * per client id. `clientId` must be the id apps/auth returned for a verified
 * key; it is re-checked against the client-id rule here and anything else
 * throws, so nothing that is not a valid client id is ever turned into an
 * account. Nothing from a request may be passed here.
 *
 * The email's local part can reach 71 characters (`client-` and a 64-character
 * id), past the 64 an RFC 5321 mailbox allows. Nothing validates it: the
 * address is an identifier in a `text` column, apps/auth holds no account for
 * it, and no mail is ever sent to `@system.ansari.chat`.
 */
export function clientSystemAccount(clientId: string): SystemAccount {
  if (!isApiClientId(clientId)) throw new Error('clientSystemAccount: not an API client id');
  if (Object.hasOwn(CLIENT_ACCOUNT_EXCEPTIONS, clientId)) return registryAccount(CLIENT_ACCOUNT_EXCEPTIONS[clientId]);
  return {
    systemKey: `${CLIENT_SYSTEM_KEY_PREFIX}${clientId}`,
    email: `${CLIENT_SYSTEM_EMAIL_PREFIX}${clientId}${SYSTEM_EMAIL_DOMAIN}`,
    firstName: 'API Client',
    lastName: clientId,
    source: clientId,
  };
}

/** True when `normalizedEmail` is under the reserved system domain. */
export function isSystemAddress(normalizedEmail: string): boolean {
  return normalizedEmail.endsWith(SYSTEM_EMAIL_DOMAIN);
}
