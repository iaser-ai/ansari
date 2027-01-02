// Service users and their keys (spec 329). A service (the WhatsApp service,
// the MCP server, an API client such as a leaderboard harness) is one auth user with no credential, resolved by its
// `{ providerId: 'service', accountId: <name> }` account row, never by email.
// Only apps/auth's service-keys script creates one; its keys are created and
// changed in process through the api-key plugin, whose HTTP surface is blocked.
//
// Permissions and base key prefixes are fixed here, per service, so the script
// takes no free-form permissions (a key keeps the ones its entry had at creation
// until update-permissions sets the entry's current ones): a key for one service is refused at
// another's route. A key's full prefix adds its environment (keyPrefix). The
// same entry says which client id a key must carry and whether apps/auth's
// verify route serves the service (#441), so a new machine caller is a
// registry entry and not a route change.
import { and, asc, eq } from 'drizzle-orm';

import type { Db } from './db';
import { isApiClientId, isMcpClientId } from '@ansari/types/attribution';
import { ENVIRONMENTS, type Environment } from '@ansari/types/environment';

import {
  API_KEY_BOUNDS,
  API_VERIFY_DAILY_ALERT,
  API_VERIFY_KEY_ALERT,
  API_VERIFY_UNAUTHORIZED_ALERT,
  MCP_KEY_BOUNDS,
  MCP_VERIFY_DAILY_ALERT,
  MCP_VERIFY_KEY_ALERT,
  MCP_VERIFY_UNAUTHORIZED_ALERT,
  WHATSAPP_KEY_BOUNDS,
} from './limits';
import { serviceAddress } from './reserved';
import { account, apikey, users } from './schema';

/** The account provider that marks a service user. Better Auth has no such provider, so no one signs in with it. */
export const SERVICE_PROVIDER_ID = 'service';

/** `users.registered_via` for a service user. */
export const SERVICE_REGISTERED_VIA = 'service';

/**
 * Every service that may hold keys: `whatsapp` for the token exchange (spec
 * 329), `ansari-mcp` for apps/api's `/v2/mcp-complete` (#314) and
 * `api` for apps/api's `/v1/chat/completions` (#441), the last two
 * through the verify route. Each has its own bounds in limits.ts.
 *
 * - `clientId` is the ONE rule for the client id a key of the service carries:
 *   `null` leaves it free (it defaults to the service name); otherwise
 *   `accepts` decides and `refusal` is the script's fixed refusal, which never
 *   holds the value. The script reads it at creation and the verify route at
 *   verify, so the two cannot disagree.
 * - `oneActiveKeyPerClientId` (#441, Amendment A2a): limits are per key, so
 *   a client with two live keys has twice its limits. Where true, the script's
 *   create-key refuses a client id that already has an enabled key, and rotate
 *   is the one way to issue a second.
 * - `verify` says whether `POST /api/service/verify-key` serves the service:
 *   `null` for `whatsapp`, whose only consumer is the token exchange.
 *   `discloseLimits` is whether a key refused for its rate-limit window or its
 *   daily budget is answered as "limited" (so the caller can answer 429), or
 *   with the plain refusal. `alerts` are the thresholds of the route's alerts
 *   for the service (limits.ts): ALERTS, never caps.
 */
export const SERVICES = {
  whatsapp: {
    // `mint` is the token exchange (spec 329); `remap` is the BSUID rotation route (spec 359). Both are the same caller
    // and the same key, so they share one entry: no new service, no new key to issue, no new scanning pattern.
    permissions: { whatsapp: ['mint', 'remap'] },
    prefix: 'ansari_wa_',
    bounds: WHATSAPP_KEY_BOUNDS,
    clientId: null,
    oneActiveKeyPerClientId: false,
    verify: null,
  },
  'ansari-mcp': {
    permissions: { mcp: ['complete'] },
    prefix: 'ansari_mcp_',
    bounds: MCP_KEY_BOUNDS,
    clientId: {
      accepts: isMcpClientId,
      refusal:
        'ansari-mcp keys need --client-id: ansari-mcp, or ansari-mcp- and a suffix of lowercase letters, digits, dots, underscores and hyphens (64 characters at most). Nothing was written.',
    },
    oneActiveKeyPerClientId: false,
    verify: {
      discloseLimits: false,
      alerts: { keyWindow: MCP_VERIFY_KEY_ALERT, daily: MCP_VERIFY_DAILY_ALERT, unauthorized: MCP_VERIFY_UNAUTHORIZED_ALERT },
    },
  },
  api: {
    permissions: { api: ['complete'] },
    prefix: 'ansari_api_',
    bounds: API_KEY_BOUNDS,
    clientId: {
      accepts: isApiClientId,
      refusal:
        'api keys need --client-id, the name of the client the key is for: lowercase letters, digits, dots, underscores and hyphens, starting with a letter or digit (64 characters at most), and not a reserved name (invalid, web, legacy, ai-skill, whatsapp, api, anything starting with askansari- or ansari-mcp). Nothing was written.',
    },
    oneActiveKeyPerClientId: true,
    verify: {
      discloseLimits: true,
      alerts: {
        keyWindow: API_VERIFY_KEY_ALERT,
        daily: API_VERIFY_DAILY_ALERT,
        unauthorized: API_VERIFY_UNAUTHORIZED_ALERT,
      },
    },
  },
} as const;

export type ServiceName = keyof typeof SERVICES;

export function isServiceName(name: string): name is ServiceName {
  return Object.hasOwn(SERVICES, name);
}

/** The services the verify route serves: every entry whose `verify` is not null. */
export type VerifiableServiceName = {
  [Name in ServiceName]: (typeof SERVICES)[Name]['verify'] extends null ? never : Name;
}[ServiceName];

/**
 * A key's prefix names the environment it was issued in (#314, owner
 * 2026-11-12, Amendments 2 and 3): `ansari_<service>_<environment>_`, e.g.
 * `ansari_wa_production_`, `ansari_mcp_staging_`, where the environment is the
 * issuing apps/auth's ENVIRONMENT (one vocabulary with apps/api and Sentry). The script reads it from its process env; each route accepts
 * only its own environment's prefix, so a key leaked from one environment is
 * readable as such and refused in another.
 */
export function keyPrefix(service: ServiceName, environment: Environment): string {
  return `${SERVICES[service].prefix}${environment}_`;
}

/**
 * The compatibility window for keys issued before #314 (no environment in the
 * prefix): at least one live staging WhatsApp key is one. While it is open the
 * WhatsApp routes still accept LEGACY_PREFIXES, the secret-scanning patterns
 * still catch them, and the script still refuses them pasted into a flag. It
 * closes when `list` shows no live unlabelled key on any database: set this to
 * false and re-register the scanning patterns (the runbook's "Rotate legacy
 * keys" step and its follow-up issue). Typed `boolean`, so both states are
 * live code: the pure builders below take the state as a parameter, and the
 * tests run both.
 */
export const LEGACY_UNLABELLED_KEYS: boolean = true;

/**
 * The unlabelled prefixes keys were issued with before #314, per service:
 * WhatsApp's bare base prefix and `wa_`, the prefix before the 2026-10-30
 * rename (the runbook's "prefix change"), since a live `wa_` key cannot be
 * ruled out. None for `ansari-mcp`: its key path ships with #314, so no
 * unlabelled MCP key can exist, and the MCP window is closed from the start
 * (second review, finding 1). None for `api`, for the same reason: its
 * key path ships with #441.
 */
export const LEGACY_PREFIXES: Readonly<Record<ServiceName, readonly string[]>> = {
  whatsapp: ['ansari_wa_', 'wa_'],
  'ansari-mcp': [],
  api: [],
};

/**
 * The prefixes a route of `service` running as `environment` accepts, with the
 * window open (`legacy`) or closed: that environment's, plus LEGACY_PREFIXES
 * while the window is open. Any other stored prefix (another environment's,
 * another service's, a hand-made one) is the route's ordinary refusal.
 */
export function acceptedKeyPrefixesFor(service: ServiceName, environment: Environment, legacy: boolean): readonly string[] {
  const own = keyPrefix(service, environment);
  return legacy ? [own, ...LEGACY_PREFIXES[service]] : [own];
}

/** acceptedKeyPrefixesFor with the window as it stands (LEGACY_UNLABELLED_KEYS). */
export function acceptedKeyPrefixes(service: ServiceName, environment: Environment): readonly string[] {
  return acceptedKeyPrefixesFor(service, environment, LEGACY_UNLABELLED_KEYS);
}

/** True when a verified key's stored prefix is one `service`'s route in `environment` accepts. */
export function isAcceptedKeyPrefix(service: ServiceName, environment: Environment, prefix: unknown): boolean {
  return typeof prefix === 'string' && acceptedKeyPrefixes(service, environment).includes(prefix);
}

/** The plugin's key body: 64 letters (its default length and alphabet). */
const KEY_BODY = '[A-Za-z]{64}';

/**
 * The GitHub custom secret-scanning pattern for `service`, window open
 * (`legacy`) or closed: the base prefix, an ENVIRONMENT segment (optional only
 * while the window is open and the bare base prefix is a legacy prefix of the
 * service), and the plugin's 64-letter key.
 */
export function scanningPatternFor(service: ServiceName, legacy: boolean): RegExp {
  const base = SERVICES[service].prefix;
  const envs = `(?:${ENVIRONMENTS.join('|')})_`;
  const bareAccepted = legacy && LEGACY_PREFIXES[service].includes(base);
  return new RegExp(`${base}${bareAccepted ? `(?:${envs})?` : envs}${KEY_BODY}`);
}

/**
 * The extra patterns the window needs for `service`: one per legacy prefix the
 * main pattern does not already cover (today only WhatsApp's `wa_`); none
 * once the window is closed.
 */
export function legacyScanningPatternsFor(service: ServiceName, legacy: boolean): RegExp[] {
  if (!legacy) return [];
  return LEGACY_PREFIXES[service].filter((prefix) => prefix !== SERVICES[service].prefix).map((prefix) => new RegExp(`${prefix}${KEY_BODY}`));
}

/**
 * The patterns to register now (LEGACY_UNLABELLED_KEYS applied), derived from
 * the same table as keyPrefix. The script's pasted-key refusal uses these too,
 * so the three never disagree. The runbook asks the owner to register exactly
 * these (`.source`) for the organisation, and prints the closed-window sources
 * (scanningPatternFor(service, false)) for the day the window closes; tests
 * assert both against the runbook.
 */
export const SECRET_SCANNING_PATTERNS: Readonly<Record<ServiceName, RegExp>> = {
  whatsapp: scanningPatternFor('whatsapp', LEGACY_UNLABELLED_KEYS),
  'ansari-mcp': scanningPatternFor('ansari-mcp', LEGACY_UNLABELLED_KEYS),
  api: scanningPatternFor('api', LEGACY_UNLABELLED_KEYS),
};

/** The legacy patterns to register beside them now (empty once the window closes). Every accepted prefix is caught by one of the two lists (tested). */
export const LEGACY_SCANNING_PATTERNS: Readonly<Record<ServiceName, readonly RegExp[]>> = {
  whatsapp: legacyScanningPatternsFor('whatsapp', LEGACY_UNLABELLED_KEYS),
  'ansari-mcp': legacyScanningPatternsFor('ansari-mcp', LEGACY_UNLABELLED_KEYS),
  api: legacyScanningPatternsFor('api', LEGACY_UNLABELLED_KEYS),
};

export type ServiceUser = { id: string; email: string; createdAt: Date };

export type ServiceUserLookup =
  | { kind: 'none' }
  | { kind: 'one'; user: ServiceUser }
  /** `unique(provider_id, account_id)` forbids this; reported, never acted on. */
  | { kind: 'many'; ids: string[] };

/** The service's user, by its `service` account row. */
export async function findServiceUser(db: Db, name: ServiceName): Promise<ServiceUserLookup> {
  const rows = await db
    .select({ id: users.id, email: users.email, createdAt: users.createdAt })
    .from(account)
    .innerJoin(users, eq(users.id, account.userId))
    .where(and(eq(account.providerId, SERVICE_PROVIDER_ID), eq(account.accountId, name)))
    .orderBy(asc(users.createdAt));
  const [first] = rows;
  if (!first) return { kind: 'none' };
  if (rows.length > 1) return { kind: 'many', ids: rows.map((r) => r.id) };
  return { kind: 'one', user: first };
}

/**
 * Create the service's user (no credential, role `user`) and its `service`
 * account row in one transaction: a failure leaves neither. A second user for
 * the same name fails on the address and on `unique(provider_id, account_id)`.
 */
export async function createServiceUser(db: Db, name: ServiceName): Promise<ServiceUser> {
  return db.transaction(async (tx) => {
    const [user] = await tx
      .insert(users)
      .values({
        name: `service-${name}`,
        email: serviceAddress(name),
        role: 'user',
        registeredVia: SERVICE_REGISTERED_VIA,
      })
      .returning({ id: users.id, email: users.email, createdAt: users.createdAt });
    if (!user) throw new Error('service user insert returned no row');
    await tx.insert(account).values({
      providerId: SERVICE_PROVIDER_ID,
      accountId: name,
      userId: user.id,
    });
    return user;
  });
}

/** A key as the script shows it: every column except the hash. */
export type ServiceKey = {
  id: string;
  name: string | null;
  prefix: string | null;
  permissions: string | null;
  enabled: boolean | null;
  rateLimitMax: number | null;
  rateLimitTimeWindow: number | null;
  remaining: number | null;
  refillAmount: number | null;
  refillInterval: number | null;
  /** The plugin's metadata as stored: JSON text holding `clientId` (read it with clientIdOf). */
  metadata: string | null;
  createdAt: Date;
  lastRequest: Date | null;
};

const keyColumns = {
  id: apikey.id,
  name: apikey.name,
  prefix: apikey.prefix,
  permissions: apikey.permissions,
  enabled: apikey.enabled,
  rateLimitMax: apikey.rateLimitMax,
  rateLimitTimeWindow: apikey.rateLimitTimeWindow,
  remaining: apikey.remaining,
  refillAmount: apikey.refillAmount,
  refillInterval: apikey.refillInterval,
  metadata: apikey.metadata,
  createdAt: apikey.createdAt,
  lastRequest: apikey.lastRequest,
};

/** Every key the service user owns, oldest first. The hash is never read. */
export async function listServiceKeys(db: Db, userId: string): Promise<ServiceKey[]> {
  return db
    .select(keyColumns)
    .from(apikey)
    .where(eq(apikey.referenceId, userId))
    .orderBy(asc(apikey.createdAt), asc(apikey.id));
}

/**
 * The `clientId` a key's metadata carries, or null when there is none or it is
 * not a string. The plugin has handed metadata back both as the stored JSON
 * text (1.7.7) and as a parsed object (1.7.20), so both are read; malformed
 * text is null, never a throw. The value is returned as stored: callers apply
 * their own rule (the service's `clientId` in SERVICES).
 */
export function clientIdOf(metadata: unknown): string | null {
  let value = metadata;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const clientId = (value as Record<string, unknown>).clientId;
  return typeof clientId === 'string' ? clientId : null;
}
