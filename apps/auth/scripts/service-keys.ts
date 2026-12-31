/**
 * Service users and their API keys (spec 329). The api-key plugin's HTTP
 * surface is blocked, so this script is the only way to create a service user
 * or to issue, list, rotate, change or revoke its keys. It runs against the
 * AUTH database (`DATABASE_URL` in apps/auth's env) and needs apps/auth's full
 * env, since keys are created through Better Auth in process.
 *
 * Usage (from apps/auth/):
 *   tsx scripts/service-keys.ts create-service <service> [--confirm <service>]
 *   tsx scripts/service-keys.ts create-key <service> --rate-max <n> --rate-window <seconds> --daily <n>
 *                                          [--name <text>] [--client-id <text>] [--confirm <user id>]
 *   tsx scripts/service-keys.ts list <service>
 *   tsx scripts/service-keys.ts rotate <service> (the create-key flags)
 *   tsx scripts/service-keys.ts update-limits <service> --key <key id> --rate-max <n> --rate-window <seconds>
 *                                             --daily <n> [--confirm <key id>]
 *   tsx scripts/service-keys.ts update-permissions <service> --key <key id> [--confirm <key id>]
 *   tsx scripts/service-keys.ts revoke <service> --key <key id> [--confirm <key id>]
 *
 * Every write is two steps, as in grant-admin.ts: without `--confirm` the
 * script shows the service user and what it would do, writes nothing and
 * exits 2; only `--confirm <the id shown>` writes: the service user's id for
 * create-key and rotate, the KEY's id for update-limits, update-permissions and
 * revoke (so a confirm copied from another key's show step never writes), and the service
 * name for create-service, which has no user yet. A mismatch writes nothing
 * and exits 2. `--name` and `--client-id` take 1 to 64 letters, digits,
 * spaces, dots, underscores and hyphens, and never a key-shaped value: both
 * are printed by list and sent to Sentry. For `ansari-mcp`, `--client-id` is
 * required and must be `ansari-mcp` or `ansari-mcp-<suffix>` (#314); for
 * `api` it is required and names the client the key is for
 * (`leaderboard`, a partner's name), one key per client (#441). It is the thread
 * attribution apps/api stores for every request the key makes.
 *
 * - It prints the database as `hostname:port` only, never the URL.
 * - The script reads `ENVIRONMENT` (development, staging or production; #314
 *   Amendment 3) from its process env and refuses to run without it. It is
 *   printed under the database line before anything connects, and a new key's
 *   prefix carries it (`ansari_<service>_<environment>_`); the routes refuse a
 *   key labelled for another environment.
 * - Permissions and the base key prefix come only from the service's entry in
 *   SERVICES, never from a flag. A key stores the permissions its entry had when
 *   it was created; when the entry changes, update-permissions sets a live key's
 *   to the entry as it now is, in place: same secret, limits, remaining budget,
 *   name and metadata (#635). It refuses a revoked key. Limits are
 *   required flags with no defaults, checked against limits.ts's bounds. The
 *   budget is daily and always refills: a budget without a refill deletes the
 *   key the first time it is exhausted. There is no expiry option: a key lives
 *   until it is rotated and revoked, as the runbook schedules.
 * - The raw key is printed once, by create-key or rotate; nothing else prints
 *   a key or a hash. Revoke sets `enabled = false` and keeps the row.
 * - Every write sends one Sentry event (action, service, ids, name, and for
 *   update-permissions the permissions before and after; no key material). An
 *   update whose answer does not show the change is refused and sends none. If it cannot be flushed, or `SENTRY_DSN` is not set (nothing is
 *   attempted then), the write stands, a banner asks for the runbook's key
 *   log, and the script exits 3.
 */
import 'dotenv/config';
import * as Sentry from '@sentry/node';

import {
  createAuth,
  createDb,
  ENVIRONMENTS,
  getEnv,
  limits,
  serviceAddress,
  serviceUsers,
  type Auth,
  type Db,
  type Environment,
} from '@ansari/auth';

import { urlHostPort } from './url-host';

type ServiceName = serviceUsers.ServiceName;
type KeyLimits = limits.KeyLimits;

type KeyFlags = { limits: KeyLimits; name: string | null; clientId: string | null };

export type ServiceKeysCommand =
  | { kind: 'create-service'; service: ServiceName; confirm: string | null }
  | ({ kind: 'create-key'; service: ServiceName; confirm: string | null } & KeyFlags)
  | ({ kind: 'rotate'; service: ServiceName; confirm: string | null } & KeyFlags)
  | { kind: 'list'; service: ServiceName }
  | { kind: 'update-limits'; service: ServiceName; keyId: string; limits: KeyLimits; confirm: string | null }
  | { kind: 'update-permissions'; service: ServiceName; keyId: string; confirm: string | null }
  | { kind: 'revoke'; service: ServiceName; keyId: string; confirm: string | null };

/** The services whose keys must name their caller (a `clientId` rule in SERVICES). */
const CLIENT_ID_REQUIRED = Object.entries(serviceUsers.SERVICES)
  .filter(([, entry]) => entry.clientId !== null)
  .map(([name]) => name);

export const USAGE = [
  'Usage: tsx scripts/service-keys.ts create-service <service> [--confirm <service>]',
  '       tsx scripts/service-keys.ts create-key <service> --rate-max <n> --rate-window <seconds> --daily <n> [--name <text>] [--client-id <text>] [--confirm <user id>]',
  '       tsx scripts/service-keys.ts list <service>',
  '       tsx scripts/service-keys.ts rotate <service> --rate-max <n> --rate-window <seconds> --daily <n> [--name <text>] [--client-id <text>] [--confirm <user id>]',
  '       tsx scripts/service-keys.ts update-limits <service> --key <key id> --rate-max <n> --rate-window <seconds> --daily <n> [--confirm <key id>]',
  '       tsx scripts/service-keys.ts update-permissions <service> --key <key id> [--confirm <key id>]',
  '       tsx scripts/service-keys.ts revoke <service> --key <key id> [--confirm <key id>]',
  `Services: ${Object.keys(serviceUsers.SERVICES).join(', ')}`,
  `--client-id is required for ${CLIENT_ID_REQUIRED.join(' and ')}: ansari-mcp or ansari-mcp-<suffix> for ansari-mcp; for api, the name of the client the key is for (one live key per client id; rotate issues its replacement).`,
  `ENVIRONMENT (${ENVIRONMENTS.join(', ')}) must be set, as on the auth service: a new key's prefix carries it`,
  '(ansari_<service>_<environment>_), and each environment\'s routes refuse a key labelled for another. Check it against the',
  'database line before --confirm.',
].join('\n');

/** The refusal when ENVIRONMENT is absent or not one of ENVIRONMENTS: fixed words, never the value. */
export const ENVIRONMENT_RULE = `ENVIRONMENT is not set to one of ${ENVIRONMENTS.join(', ')} (set it as on the auth service). Refusing to run.`;

const isEnvironment = (value: string): value is Environment => (ENVIRONMENTS as readonly string[]).includes(value);

/** The exit code of a run that wrote nothing on purpose (show step, confirm mismatch). */
export const EXIT_NOTHING_WRITTEN = 2;
/** The exit code of a write whose Sentry record could not be sent. */
export const EXIT_UNRECORDED = 3;

/** How long the script waits for Sentry before it prints the key-log banner. */
export const SENTRY_FLUSH_TIMEOUT_MS = 5_000;

const SECOND_MS = 1000;

/** A refused input or state. Its message is the script's own words, safe to print. */
export class RefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RefusedError';
  }
}

const NO_EXPIRY =
  'Keys have no expiry option: a production key must not die silently. Rotate and revoke it as the runbook schedules.';
const NO_BARE_BUDGET =
  'A budget without a refill deletes the key the first time it is exhausted. Use --daily, which always refills every 24 h.';

const FLAGS_BY_KIND: Record<ServiceKeysCommand['kind'], readonly string[]> = {
  'create-service': ['--confirm'],
  'create-key': ['--rate-max', '--rate-window', '--daily', '--name', '--client-id', '--confirm'],
  rotate: ['--rate-max', '--rate-window', '--daily', '--name', '--client-id', '--confirm'],
  list: [],
  'update-limits': ['--key', '--rate-max', '--rate-window', '--daily', '--confirm'],
  'update-permissions': ['--key', '--confirm'],
  revoke: ['--key', '--confirm'],
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const isKind = (value: string | undefined): value is ServiceKeysCommand['kind'] =>
  value !== undefined && Object.hasOwn(FLAGS_BY_KIND, value);

function positiveInteger(flag: string, value: string): number {
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n)) {
    throw new RefusedError(`${flag} must be a whole number.`);
  }
  return n;
}

/**
 * The limits a key gets from its flags, all three required. The window is
 * given in seconds and stored in milliseconds; the budget always refills daily.
 */
function limitsFrom(flags: Map<string, string>): KeyLimits {
  const missing = ['--rate-max', '--rate-window', '--daily'].filter((f) => !flags.has(f));
  if (missing.length > 0) {
    throw new RefusedError(`Limits have no defaults; missing ${missing.join(', ')}.`);
  }
  return {
    rateLimitMax: positiveInteger('--rate-max', flags.get('--rate-max')!),
    rateLimitTimeWindow: positiveInteger('--rate-window', flags.get('--rate-window')!) * SECOND_MS,
    refillAmount: positiveInteger('--daily', flags.get('--daily')!),
    refillInterval: limits.KEY_REFILL_INTERVAL,
  };
}

/** A key name or client id: printed by list and sent to Sentry, so a bounded, inert charset. */
const LABEL = /^[A-Za-z0-9 ._-]{1,64}$/;

/**
 * `--name` / `--client-id`, refused unless inert. A raw key pasted into the
 * wrong flag would be printed by list and sent to Sentry, so anything that
 * holds a service's key prefix, or a run of 32 letters (a key body), is refused.
 * The value is never echoed back.
 */
function label(flag: string, value: string | undefined): string | null {
  if (value === undefined) return null;
  if (!LABEL.test(value)) {
    throw new RefusedError(`${flag} takes 1 to 64 letters, digits, spaces, dots, underscores and hyphens.`);
  }
  const lower = value.toLowerCase();
  const keyShaped =
    Object.values(serviceUsers.SERVICES).some((s) => lower.includes(s.prefix)) ||
    Object.values(serviceUsers.SECRET_SCANNING_PATTERNS).some((p) => new RegExp(p.source).test(value)) ||
    // A key's 64-letter body pasted without its prefix.
    /[A-Za-z]{32}/.test(value);
  if (keyShaped) throw new RefusedError(`${flag} looks like a key. Never paste a key into a flag; nothing was written.`);
  return value;
}

/** The refusal for an `ansari-mcp` key without a valid client id: fixed words, never the value. */
export const MCP_CLIENT_ID_RULE = serviceUsers.SERVICES['ansari-mcp'].clientId.refusal;

/** The refusal for an `api` key without a valid client id: fixed words, never the value. */
export const API_CLIENT_ID_RULE = serviceUsers.SERVICES.api.clientId.refusal;

/**
 * The client id a new key of `service` carries, by the service's one rule in
 * SERVICES. A service with a rule (`ansari-mcp`, `api`) must name its
 * caller with an id the rule accepts, since apps/auth and apps/api refuse a
 * key without one; a service without a rule defaults to its name. The value is
 * never echoed back.
 */
export function clientIdFor(service: ServiceName, clientId: string | null): string {
  const rule = serviceUsers.SERVICES[service].clientId;
  if (rule === null) return clientId ?? service;
  if (!rule.accepts(clientId)) throw new RefusedError(rule.refusal);
  return clientId;
}

export function parseArgs(argv: readonly string[]): ServiceKeysCommand {
  const [kind, service, ...rest] = argv;
  if (!isKind(kind) || service === undefined || service.startsWith('--')) throw new RefusedError(USAGE);
  if (!serviceUsers.isServiceName(service)) {
    throw new RefusedError(`Unknown service "${service}". Services: ${Object.keys(serviceUsers.SERVICES).join(', ')}.`);
  }
  const flags = new Map<string, string>();
  for (let i = 0; i < rest.length; i += 2) {
    const [flag = '', value] = [rest[i], rest[i + 1]];
    if (/^--expir/.test(flag)) throw new RefusedError(NO_EXPIRY);
    if (flag === '--remaining') throw new RefusedError(NO_BARE_BUDGET);
    if (!FLAGS_BY_KIND[kind].includes(flag)) throw new RefusedError(`${flag} is not an option of ${kind}.\n${USAGE}`);
    if (flags.has(flag)) throw new RefusedError(`${flag} is given twice.`);
    if (value === undefined || value.length === 0 || value.startsWith('--')) {
      throw new RefusedError(`${flag} needs a value.`);
    }
    flags.set(flag, value);
  }
  const confirm = flags.get('--confirm') ?? null;
  const keyId = (): string => {
    const id = flags.get('--key');
    if (id === undefined) throw new RefusedError(`${kind} needs --key <key id> (see list).`);
    if (!UUID.test(id)) throw new RefusedError('--key must be a key id as list prints it.');
    return id.toLowerCase();
  };
  switch (kind) {
    case 'create-service':
      return { kind, service, confirm };
    case 'list':
      return { kind, service };
    case 'create-key':
    case 'rotate': {
      const clientId = label('--client-id', flags.get('--client-id'));
      clientIdFor(service, clientId);
      return {
        kind,
        service,
        confirm,
        limits: limitsFrom(flags),
        name: label('--name', flags.get('--name')),
        clientId,
      };
    }
    case 'update-limits':
      return { kind, service, keyId: keyId(), limits: limitsFrom(flags), confirm };
    case 'update-permissions':
    case 'revoke':
      return { kind, service, keyId: keyId(), confirm };
  }
}

/**
 * The last check before the plugin is called: inside the service's bounds,
 * and a budget only with its daily refill. A key whose `remaining` has no
 * refill is deleted by the plugin on exhaustion.
 */
export function checkKeyLimits(service: ServiceName, values: Partial<KeyLimits>): KeyLimits {
  const { rateLimitMax, rateLimitTimeWindow, refillAmount, refillInterval } = values;
  if (refillAmount === undefined || refillInterval !== limits.KEY_REFILL_INTERVAL) {
    throw new RefusedError(NO_BARE_BUDGET);
  }
  if (rateLimitMax === undefined || rateLimitTimeWindow === undefined) {
    throw new RefusedError('A key needs a rate limit: --rate-max and --rate-window.');
  }
  const bounds = serviceUsers.SERVICES[service].bounds;
  const outside = (value: number, b: { min: number; max: number }) => value < b.min || value > b.max;
  const problems = [
    outside(rateLimitMax, bounds.rateLimitMax) &&
      `--rate-max must be ${bounds.rateLimitMax.min} to ${bounds.rateLimitMax.max}`,
    outside(rateLimitTimeWindow, bounds.rateLimitTimeWindow) &&
      `--rate-window must be ${bounds.rateLimitTimeWindow.min / SECOND_MS} to ${bounds.rateLimitTimeWindow.max / SECOND_MS} seconds`,
    outside(refillAmount, bounds.refillAmount) &&
      `--daily must be ${bounds.refillAmount.min} to ${bounds.refillAmount.max}`,
  ].filter((p): p is string => typeof p === 'string');
  if (problems.length > 0) throw new RefusedError(`Out of bounds (limits.ts): ${problems.join('; ')}.`);
  return { rateLimitMax, rateLimitTimeWindow, refillAmount, refillInterval };
}

/** One durable record of a write: never key material. */
export type KeyEvent = {
  action: Exclude<ServiceKeysCommand['kind'], 'list'>;
  service: ServiceName;
  userId: string;
  keyId: string | null;
  name: string | null;
  /** update-permissions only, as JSON text: Sentry would flatten nested values. */
  permissionsBefore?: string | null;
  permissionsAfter?: string;
};

/** An event as the operator copies it into the runbook's key log. */
const eventText = (e: KeyEvent): string =>
  `action ${e.action}, service ${e.service}, user ${e.userId}, key ${e.keyId ?? '-'}, name ${e.name ?? '-'}` +
  (e.permissionsAfter === undefined ? '' : `, permissions ${e.permissionsBefore ?? 'none'} -> ${e.permissionsAfter}`);

export type ScriptResult = { lines: string[]; exitCode: number; events: KeyEvent[] };

/** `environment` is the validated ENVIRONMENT: a new key's prefix names it. */
/**
 * For an `api` key: its rate as requests per minute, beside apps/api's per-IP
 * cap, which is per minute and counts the client before its key is verified
 * (#441, Amendment A3). The script cannot read apps/api's variable, so it
 * states the rate, compares it with the default and leaves the variable to the
 * operator. Nothing for the other services: the cap does not sit in front of
 * their keys' limits in the same way.
 */
function perMinuteLines(service: ServiceName, l: { rateLimitMax: number; rateLimitTimeWindow: number }): string[] {
  if (service !== 'api') return [];
  const rate = limits.maxPerMinute(l);
  const cap = limits.API_IP_CAP_DEFAULT_PER_MINUTE;
  return [
    `  That is up to ${rate} requests in one minute. apps/api's per-IP cap (API_IP_RATE_LIMIT_PER_MINUTE, default ${cap}) is per minute and must stay above it.`,
    ...(rate >= cap
      ? [`  !! ${rate} a minute is not below the default cap of ${cap}: raise API_IP_RATE_LIMIT_PER_MINUTE on apps/api FIRST, or the cap answers this client 429 before its key's own limit.`]
      : []),
  ];
}

export type ScriptContext = { db: Db; auth: Auth; environment: Environment; now?: Date };

const describeLimits = (l: {
  rateLimitMax: number | null;
  rateLimitTimeWindow: number | null;
  refillAmount: number | null;
  refillInterval: number | null;
}) =>
  `${l.rateLimitMax} per ${(l.rateLimitTimeWindow ?? 0) / SECOND_MS} s; ` +
  `budget ${l.refillAmount} per ${(l.refillInterval ?? 0) / 3_600_000} h`;

const iso = (d: Date | null) => (d ? d.toISOString() : 'never');

function keyLines(key: serviceUsers.ServiceKey): string[] {
  return [
    `  key ${key.id}`,
    `    name          ${key.name ?? ''}`,
    `    prefix        ${key.prefix ?? ''}`,
    `    permissions   ${key.permissions ?? ''}`,
    `    client_id     ${serviceUsers.clientIdOf(key.metadata) ?? ''}`,
    `    enabled       ${key.enabled}`,
    `    limits        ${describeLimits(key)}; remaining ${key.remaining}`,
    `    created       ${iso(key.createdAt)}`,
    `    last request  ${iso(key.lastRequest)}`,
  ];
}

const command = (argv: string) => `  tsx scripts/service-keys.ts ${argv}`;

/** The service user every key command acts for; refuses none and many. */
async function serviceUser(db: Db, service: ServiceName): Promise<serviceUsers.ServiceUser> {
  const found = await serviceUsers.findServiceUser(db, service);
  if (found.kind === 'none') {
    throw new RefusedError(`No service user for "${service}". Create it first: create-service ${service}.`);
  }
  if (found.kind === 'many') {
    throw new RefusedError(
      `${found.ids.length} users claim service "${service}" (${found.ids.join(', ')}); refusing to act. Resolve this by hand.`
    );
  }
  return found.user;
}

const userLines = (service: ServiceName, user: serviceUsers.ServiceUser) => [
  `Service user for ${service}:`,
  `  id          ${user.id}`,
  `  email       ${user.email}`,
  `  created_at  ${user.createdAt.toISOString()}`,
];

const nothingWritten = (lines: string[]): ScriptResult => ({ lines, exitCode: EXIT_NOTHING_WRITTEN, events: [] });

const mismatch = (expected: string): ScriptResult =>
  nothingWritten([
    `The --confirm value is not ${expected}. Nothing was written. Run without --confirm to see it.`,
  ]);

/** Key flags in the form a show step tells the operator to rerun. */
const flagsText = (l: KeyLimits) =>
  `--rate-max ${l.rateLimitMax} --rate-window ${l.rateLimitTimeWindow / SECOND_MS} --daily ${l.refillAmount}`;

const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;

/** The service's permissions as its registry entry has them now: the only source of a key's permissions. */
const registryPermissions = (service: ServiceName): Record<string, string[]> =>
  Object.fromEntries(Object.entries(serviceUsers.SERVICES[service].permissions).map(([k, v]) => [k, [...v]]));

/** Permissions as one text whatever the order of resources and actions; null when they are not a permission set. */
function canonicalPermissions(value: unknown): string | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const entries = Object.entries(value);
  if (!entries.every(([, actions]) => Array.isArray(actions))) return null;
  return JSON.stringify(entries.map(([k, actions]) => [k, [...(actions as unknown[])].sort()]).sort());
}

/**
 * A key's permissions as an object, from the stored JSON text or from the
 * plugin, which may hand back either form (as it has for metadata: see
 * clientIdOf); null when text is not JSON.
 */
function parsedPermissions(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

async function createKey(
  ctx: ScriptContext,
  service: ServiceName,
  userId: string,
  flags: KeyFlags
): Promise<{ id: string; key: string; name: string }> {
  const checked = checkKeyLimits(service, flags.limits);
  const prefix = serviceUsers.keyPrefix(service, ctx.environment);
  // Default name: the service and the minute it was created, so a rotation's two keys differ.
  const name = flags.name ?? `${service} ${(ctx.now ?? new Date()).toISOString().slice(0, 16)}Z`;
  const created = await ctx.auth.api.createApiKey({
    body: {
      userId,
      prefix,
      name,
      permissions: registryPermissions(service),
      metadata: { clientId: clientIdFor(service, flags.clientId) },
      rateLimitEnabled: true,
      rateLimitTimeWindow: checked.rateLimitTimeWindow,
      rateLimitMax: checked.rateLimitMax,
      remaining: checked.refillAmount,
      refillAmount: checked.refillAmount,
      refillInterval: checked.refillInterval,
    },
  });
  return { id: created.id, key: created.key, name };
}

/** The new key, framed so the operator sees it is shown once and where it goes. */
const rawKeyLines = (key: string) => [
  '================ NEW KEY: SHOWN ONCE, NEVER STORED ================',
  key,
  "Put it in the service's credential store now, as the runbook says. It cannot be shown again.",
  '===================================================================',
];

async function ownedKey(db: Db, userId: string, keyId: string): Promise<serviceUsers.ServiceKey> {
  const key = (await serviceUsers.listServiceKeys(db, userId)).find((k) => k.id === keyId);
  if (!key) throw new RefusedError(`Key ${keyId} is not a key of this service (see list).`);
  return key;
}

type KeyChanges = Partial<KeyLimits> & { remaining?: number; enabled?: boolean; permissions?: Record<string, string[]> };

/**
 * Changes one key through the plugin, and refuses unless the answer shows the
 * change: the plugin answers with the row it had read when its update matched
 * none, so its success alone proves nothing. `event` is the record the caller
 * returns once this has passed; a refusal records nothing, so it says how to.
 */
async function updateKey(ctx: ScriptContext, event: KeyEvent & { keyId: string }, changes: KeyChanges): Promise<void> {
  const updated: Record<string, unknown> = await ctx.auth.api.updateApiKey({
    body: { keyId: event.keyId, userId: event.userId, ...changes },
  });
  const shown = Object.entries(changes).every(([field, value]) =>
    field === 'permissions'
      ? canonicalPermissions(parsedPermissions(updated[field])) === canonicalPermissions(value)
      : updated[field] === value
  );
  if (shown) return;
  throw new RefusedError(
    [
      `Key ${event.keyId}: the update's answer does not show the change, so it probably changed no row. No Sentry record was sent.`,
      `Check the key with: list ${event.service}`,
      "If the key did change, record it by hand in the runbook's key log:",
      `  ${eventText(event)}`,
    ].join('\n')
  );
}

/** Runs one command and returns the lines to print, the exit code and the events to record. */
export async function runServiceKeys(ctx: ScriptContext, cmd: ServiceKeysCommand): Promise<ScriptResult> {
  const { db } = ctx;
  if (cmd.kind === 'create-service') {
    const found = await serviceUsers.findServiceUser(db, cmd.service);
    if (found.kind !== 'none') {
      throw new RefusedError(`Service "${cmd.service}" already has a service user; nothing was written.`);
    }
    if (cmd.confirm === null) {
      return nothingWritten([
        `No service user for ${cmd.service}. This would create:`,
        `  email       ${serviceAddress(cmd.service)} (no credential, role user)`,
        `  account     provider service, account id ${cmd.service}`,
        'Nothing was written. To create it, run:',
        command(`create-service ${cmd.service} --confirm ${cmd.service}`),
      ]);
    }
    if (cmd.confirm !== cmd.service) return mismatch(`the service name (${cmd.service})`);
    const user = await serviceUsers.createServiceUser(db, cmd.service);
    return {
      lines: [`Created service user ${user.id} (${user.email}) for ${cmd.service}.`],
      exitCode: 0,
      events: [{ action: cmd.kind, service: cmd.service, userId: user.id, keyId: null, name: null }],
    };
  }

  const user = await serviceUser(db, cmd.service);
  const keys = await serviceUsers.listServiceKeys(db, user.id);

  if (cmd.kind === 'list') {
    return {
      lines: [...userLines(cmd.service, user), `${keys.length} key(s):`, ...keys.flatMap(keyLines)],
      exitCode: 0,
      events: [],
    };
  }

  if (cmd.kind === 'create-key' || cmd.kind === 'rotate') {
    checkKeyLimits(cmd.service, cmd.limits);
    clientIdFor(cmd.service, cmd.clientId);
    // One active key per client id (#441, Amendment A2a): where the service
    // has the rule, "live" is the client's own enabled keys, create-key refuses
    // a client that has one, and rotate is the one way to issue a second.
    const perClient = serviceUsers.SERVICES[cmd.service].oneActiveKeyPerClientId;
    const live = keys.filter(
      (k) => k.enabled && (!perClient || serviceUsers.clientIdOf(k.metadata) === cmd.clientId)
    );
    if (cmd.kind === 'rotate' && live.length === 0) {
      throw new RefusedError(
        perClient
          ? `Service "${cmd.service}" has no live key for this client id to rotate; use create-key.`
          : `Service "${cmd.service}" has no live key to rotate; use create-key.`
      );
    }
    if (cmd.kind === 'create-key' && perClient && live.length > 0) {
      throw new RefusedError(
        [
          `Service "${cmd.service}" already has a live key for this client id: ${live.map((k) => k.id).join(', ')}.`,
          'Limits are per key, so a client holds one live key. Nothing was written.',
          'To replace it, run rotate with the same flags, then revoke the old key once the client has switched.',
        ].join('\n')
      );
    }
    const extra = [cmd.name && `--name ${quote(cmd.name)}`, cmd.clientId && `--client-id ${quote(cmd.clientId)}`]
      .filter(Boolean)
      .join(' ');
    if (cmd.confirm === null) {
      return nothingWritten([
        ...userLines(cmd.service, user),
        `${live.length} live key(s): ${live.map((k) => k.id).join(', ') || 'none'}`,
        `This would create a key with ${describeLimits(cmd.limits)}.`,
        ...perMinuteLines(cmd.service, cmd.limits),
        `  environment ${ctx.environment} (prefix ${serviceUsers.keyPrefix(cmd.service, ctx.environment)})`,
        'Nothing was written. If this is the service and environment you mean, run:',
        command(`${cmd.kind} ${cmd.service} ${flagsText(cmd.limits)}${extra ? ` ${extra}` : ''} --confirm ${user.id}`),
      ]);
    }
    if (cmd.confirm !== user.id) return mismatch(`this service user's id`);
    const created = await createKey(ctx, cmd.service, user.id, cmd);
    const rotated =
      cmd.kind === 'rotate'
        ? [
            `Old live key(s): ${live.map((k) => k.id).join(', ')}`,
            'Once the consumer runs on the new key, revoke each old one:',
            ...live.map((k) => command(`revoke ${cmd.service} --key ${k.id} --confirm ${k.id}`)),
            'Until then both keys are live, each with its own limits, so the client has two sets; keep the overlap short.',
          ]
        : [];
    return {
      lines: [
        `Created ${ctx.environment} key ${created.id} (${created.name}) for ${cmd.service}: ${describeLimits(cmd.limits)}.`,
        ...perMinuteLines(cmd.service, cmd.limits),
        ...rawKeyLines(created.key),
        ...rotated,
      ],
      exitCode: 0,
      events: [{ action: cmd.kind, service: cmd.service, userId: user.id, keyId: created.id, name: created.name }],
    };
  }

  const key = await ownedKey(db, user.id, cmd.keyId);
  const event = { action: cmd.kind, service: cmd.service, userId: user.id, keyId: key.id, name: key.name };
  if (cmd.kind === 'update-limits') {
    const checked = checkKeyLimits(cmd.service, cmd.limits);
    if (cmd.confirm === null) {
      return nothingWritten([
        ...userLines(cmd.service, user),
        ...keyLines(key),
        `This would set ${describeLimits(checked)}, and today's remaining budget to ${checked.refillAmount}.`,
        ...perMinuteLines(cmd.service, checked),
        'Nothing was written. To apply it, run:',
        command(`update-limits ${cmd.service} --key ${key.id} ${flagsText(checked)} --confirm ${key.id}`),
      ]);
    }
    if (cmd.confirm !== key.id) return mismatch(`this key's id`);
    // The new budget starts now: `remaining` is set to it with the refill.
    await updateKey(ctx, event, { ...checked, remaining: checked.refillAmount });
    return {
      lines: [`Updated key ${key.id} (${key.name ?? ''}): ${describeLimits(checked)}.`, ...perMinuteLines(cmd.service, checked)],
      exitCode: 0,
      events: [event],
    };
  }

  if (cmd.kind === 'update-permissions') {
    if (!key.enabled) {
      throw new RefusedError(`Key ${key.id} is revoked; its permissions are not changed. Nothing was written.`);
    }
    if (cmd.confirm !== null && cmd.confirm !== key.id) return mismatch(`this key's id`);
    const permissions = registryPermissions(cmd.service);
    if (canonicalPermissions(parsedPermissions(key.permissions)) === canonicalPermissions(permissions)) {
      return nothingWritten([
        ...userLines(cmd.service, user),
        ...keyLines(key),
        `The key already has the permissions of ${cmd.service}'s registry entry. Nothing was written.`,
      ]);
    }
    if (cmd.confirm === null) {
      return nothingWritten([
        ...userLines(cmd.service, user),
        ...keyLines(key),
        `This would set the key's permissions to ${JSON.stringify(permissions)}, ${cmd.service}'s registry entry.`,
        'The secret, limits, remaining budget, name and metadata stay as they are.',
        'Nothing was written. To apply it, run:',
        command(`update-permissions ${cmd.service} --key ${key.id} --confirm ${key.id}`),
      ]);
    }
    const permissionsAfter = JSON.stringify(permissions);
    const recorded = { ...event, permissionsBefore: key.permissions, permissionsAfter };
    await updateKey(ctx, recorded, { permissions });
    return {
      lines: [`Updated key ${key.id} (${key.name ?? ''}): permissions ${permissionsAfter} (were ${key.permissions ?? 'none'}).`],
      exitCode: 0,
      events: [recorded],
    };
  }

  if (cmd.confirm === null) {
    return nothingWritten([
      ...userLines(cmd.service, user),
      ...keyLines(key),
      'This would revoke the key (enabled = false; the row is kept).',
      'Nothing was written. To revoke it, run:',
      command(`revoke ${cmd.service} --key ${key.id} --confirm ${key.id}`),
    ]);
  }
  if (cmd.confirm !== key.id) return mismatch(`this key's id`);
  await updateKey(ctx, event, { enabled: false });
  return {
    lines: [`Revoked key ${key.id} (${key.name ?? ''}): enabled = false; the row is kept.`],
    exitCode: 0,
    events: [event],
  };
}

/** Where the durable record goes: Sentry in the script, a spy transport in tests. */
export type Recorder = {
  capture: (event: KeyEvent) => void;
  /** True when every captured event was sent within the timeout. */
  flush: (timeoutMs: number) => Promise<boolean>;
  /** Why nothing can be recorded, when that is known up front (printed in the banner). */
  reason?: string;
};

export const KEY_EVENT_MESSAGE = 'auth: service key operator action';

export const sentryRecorder: Recorder = {
  capture(event) {
    Sentry.captureMessage(KEY_EVENT_MESSAGE, {
      level: 'info',
      tags: { alert: 'auth-service-key', action: event.action, service: event.service },
      extra: { ...event },
    });
  },
  async flush(timeoutMs) {
    try {
      return await Sentry.flush(timeoutMs);
    } catch {
      return false;
    }
  },
};

/**
 * No `SENTRY_DSN`: nothing is captured or flushed, on purpose, and every
 * write takes the unrecorded path (banner, key log, exit 3). It does not rely
 * on an uninitialised Sentry's flush happening to answer false.
 */
export const unrecordedRecorder: Recorder = {
  capture() {},
  flush: async () => false,
  reason: 'SENTRY_DSN is not set: no record was attempted.',
};

/**
 * The script's Sentry init: its events carry ENVIRONMENT, like apps/auth's own
 * (#314 Amendment 3), never NODE_ENV, which is `production` on staging too. An
 * absent or unknown ENVIRONMENT never gets here: main() refuses it first.
 */
export function scriptSentryInit(dsn: string, environment: Environment) {
  return { dsn, environment, ...SCRIPT_SENTRY_OPTIONS };
}

/**
 * The validated ENVIRONMENT, or null when it is absent or not one of
 * ENVIRONMENTS. main() checks it before scriptRecorder, so Sentry is never
 * initialised under an operator's typo (second review, finding 8).
 */
export function validEnvironment(value: string | undefined): Environment | null {
  return value !== undefined && isEnvironment(value) ? value : null;
}

/** The script's recorder: Sentry when a DSN is set (initialised here), otherwise none. */
export function scriptRecorder(dsn: string | undefined, environment: Environment): Recorder {
  if (!dsn) return unrecordedRecorder;
  Sentry.init(scriptSentryInit(dsn, environment));
  return sentryRecorder;
}

function unrecordedBanner(events: KeyEvent[], reason: string | undefined): string[] {
  const bar = '!'.repeat(72);
  return [
    bar,
    '!! THE SENTRY RECORD OF THIS ACTION WAS NOT SENT. THE WRITE ABOVE STANDS.',
    ...(reason ? [`!! ${reason}`] : []),
    "!! Record it by hand in the runbook's key log now:",
    ...events.map(
      (e) => `!!   ${eventText(e)}`
    ),
    bar,
  ];
}

/** A refusal is reported in full; anything else by its name only (no driver detail, no key). */
export function scriptError(err: unknown): string {
  if (err instanceof RefusedError) return err.message;
  return err instanceof Error ? err.name : 'unknown';
}

export type ScriptDeps = {
  databaseUrl: string | undefined;
  /** ENVIRONMENT as the process has it, unvalidated: the script refuses an absent or unknown value. */
  environment: string | undefined;
  connect: () => Omit<ScriptContext, 'environment'>;
  recorder: Recorder;
  /** Prints one line at once (console.log in the script). */
  print: (line: string) => void;
  flushTimeoutMs?: number;
};

/**
 * The whole script: database URL check, parse, `hostname:port`, run, and the
 * durable record. Each line is printed as it is produced, so the database
 * host is on the operator's screen before anything connects or writes.
 * Returns every printed line and the exit code.
 */
export async function serviceKeys(argv: readonly string[], deps: ScriptDeps): Promise<{ lines: string[]; exitCode: number }> {
  const lines: string[] = [];
  const emit = (...out: string[]) => {
    for (const line of out) {
      lines.push(line);
      deps.print(line);
    }
  };
  if (!deps.databaseUrl) {
    emit('DATABASE_URL is not set (the AUTH database). Refusing to run.');
    return { lines, exitCode: 1 };
  }
  const host = urlHostPort(deps.databaseUrl);
  if (host === null) {
    emit('DATABASE_URL does not parse as a URL. Refusing to run.');
    return { lines, exitCode: 1 };
  }
  emit(`Auth database: ${host}`);
  const environment = deps.environment;
  if (environment === undefined || !isEnvironment(environment)) {
    emit(ENVIRONMENT_RULE);
    return { lines, exitCode: 1 };
  }
  emit(`Environment: ${environment} (a new key's prefix carries it: ansari_<service>_${environment}_)`);
  let result: ScriptResult;
  try {
    const cmd = parseArgs(argv);
    result = await runServiceKeys({ ...deps.connect(), environment }, cmd);
  } catch (err) {
    emit(`service-keys refused: ${scriptError(err)}`);
    return { lines, exitCode: 1 };
  }
  emit(...result.lines);
  if (result.events.length === 0) return { lines, exitCode: result.exitCode };
  for (const event of result.events) deps.recorder.capture(event);
  if (await deps.recorder.flush(deps.flushTimeoutMs ?? SENTRY_FLUSH_TIMEOUT_MS)) {
    return { lines, exitCode: result.exitCode };
  }
  emit(...unrecordedBanner(result.events, deps.recorder.reason));
  return { lines, exitCode: EXIT_UNRECORDED };
}

/**
 * Sentry options for this script. Breadcrumbs are off: with Sentry's default
 * Console integration every console line becomes a breadcrumb on the next
 * event, and the line before the operator event is the raw key. There is no
 * `beforeSend` (unlike `SERVICE_SENTRY_OPTIONS`): a CLI handles no HTTP
 * request, so no request data is attached to its events.
 */
export const SCRIPT_SENTRY_OPTIONS = {
  sendDefaultPii: false,
  maxBreadcrumbs: 0,
  beforeBreadcrumb: () => null,
} as const;

/**
 * The script's printer: straight to stdout, not through `console`, which
 * Sentry instruments. Breadcrumbs are off as well; either alone keeps the key
 * out of an event.
 */
export function printLine(line: string): void {
  process.stdout.write(`${line}\n`);
}

async function main(): Promise<void> {
  const environment = validEnvironment(process.env.ENVIRONMENT);
  if (environment === null) {
    printLine(ENVIRONMENT_RULE);
    process.exit(1);
  }
  const recorder = scriptRecorder(process.env.SENTRY_DSN, environment);
  const { exitCode } = await serviceKeys(process.argv.slice(2), {
    databaseUrl: process.env.DATABASE_URL,
    environment, // validated above: one validation
    connect: () => {
      try {
        getEnv();
      } catch (err) {
        // Names the missing variables, never a value.
        throw new RefusedError(err instanceof Error ? err.message : 'apps/auth env is incomplete');
      }
      const db = createDb();
      return { db, auth: createAuth(db) };
    },
    recorder,
    print: printLine,
  });
  process.exit(exitCode);
}

if (process.argv[1]?.endsWith('service-keys.ts')) {
  main().catch((err: unknown) => {
    console.error('service-keys failed:', scriptError(err));
    process.exit(1);
  });
}
