import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { limits } from '../../../packages/auth/src';
import { envSchema as authEnvSchema } from '../../../packages/auth/src/env';
import { DEFAULT_API_IP_RATE_LIMIT_PER_MINUTE, envSchema } from '@/lib/config';
import { TOO_MANY_REQUESTS_DETAIL } from '@/lib/ip-rate-limit';

/**
 * docs/self-hosting.md against the code (issue #21; spec 300 amendment H-7).
 * apps/auth runs no admin check at boot any more, so the docs must not send an
 * operator to triage one, and must describe the two-step grant.
 */

const doc = readFileSync(resolve(__dirname, '../../../docs/self-hosting.md'), 'utf8');
const entry = readFileSync(resolve(__dirname, '../../auth/src/index.ts'), 'utf8');

describe('self-hosting docs: admins (H-7)', () => {
  it('apps/auth has no boot admin check, and the docs say so', () => {
    expect(existsSync(resolve(__dirname, '../../auth/src/startup-checks.ts'))).toBe(false);
    expect(entry).not.toMatch(/assertConfiguredAdminsExist|startup-checks/);
    expect(doc).toMatch(/`apps\/auth` runs no admin check at boot/);
    expect(doc).not.toMatch(/Admin bootstrap check could not reach the database|has no account|role is not admin/);
  });

  it('points operators at the two-step grant script', () => {
    expect(doc).toContain('scripts/grant-admin.ts');
    expect(doc).toContain('from\n`apps/auth/`');
    expect(doc).toContain('`grant-admin.ts <email> --confirm <id>`');
    expect(existsSync(resolve(__dirname, '../../auth/scripts/grant-admin.ts'))).toBe(true);
  });

  it("keeps backend's legacy ADMIN_EMAILS until the contract PR, for the rollback", () => {
    expect(doc).toMatch(/legacy\*\* `ADMIN_EMAILS`[\s\S]*stays set on the\s+`backend` service until the contract PR/);
  });
});

describe('self-hosting docs: two databases, two services (spec 300)', () => {
  it('asks for two databases and runs both services', () => {
    expect(doc).toMatch(/two databases/i);
    expect(doc).toContain('applies packages/auth/drizzle/ to DATABASE_URL (the auth database)');
    expect(existsSync(resolve(__dirname, '../../../packages/auth/drizzle/0000_auth_schema.sql'))).toBe(true);
    expect(doc).toContain('pnpm auth dev');
    expect(doc).toContain('pnpm api dev');
  });

  it('applies production migrations by psql with both flags, never by db:migrate or db:push', () => {
    expect(doc).toContain('psql -X -v ON_ERROR_STOP=1 --single-transaction -f <file>');
    expect(doc).toMatch(/Production migrations are \*\*not\*\* applied with `pnpm db:migrate`/);
    expect(doc).not.toMatch(/applied with `pnpm db:migrate` \(from `apps\/api\/`\) against\s+the production/);
  });
});

describe('self-hosting docs: service keys and the WhatsApp exchange (spec 329)', () => {
  const section = doc.slice(doc.indexOf('### Service keys and the WhatsApp exchange'));

  it('names the route, the script and the runbook, and each exists', () => {
    expect(section).toContain('`POST /api/whatsapp/session`');
    expect(readFileSync(resolve(__dirname, '../../auth/src/alerts.ts'), 'utf8')).toContain(
      "WHATSAPP_SESSION_PATH = '/api/whatsapp/session'"
    );
    expect(section).toContain('`apps/auth/scripts/service-keys.ts`');
    expect(existsSync(resolve(__dirname, '../../auth/scripts/service-keys.ts'))).toBe(true);
    expect(section).toContain('`docs/cutover/service-keys-runbook.md`');
    expect(existsSync(resolve(__dirname, '../../../docs/cutover/service-keys-runbook.md'))).toBe(true);
  });

  it("states limits.ts's values as they are", () => {
    const initial = limits.WHATSAPP_KEY_INITIAL;
    expect(initial.rateLimitTimeWindow).toBe(60_000);
    expect(section).toContain(`(\`WHATSAPP_KEY_INITIAL\`: ${initial.rateLimitMax} per minute, 3,000 a day)`);
    expect(initial.refillAmount).toBe(3000);
    const perUser = limits.WHATSAPP_EXCHANGE_PER_USER;
    expect(section).toContain(`(\`WHATSAPP_EXCHANGE_PER_USER\`: ${perUser.max} per\n${perUser.window / 60} minutes)`);
    const { rateLimitMax, rateLimitTimeWindow, refillAmount } = limits.WHATSAPP_KEY_BOUNDS;
    expect([rateLimitTimeWindow.min, rateLimitTimeWindow.max]).toEqual([1000, 24 * 60 * 60 * 1000]);
    const n = (v: number) => v.toLocaleString('en-US');
    expect(section).toContain(
      `(\`WHATSAPP_KEY_BOUNDS\`, inclusive: \`--rate-max\` ${n(rateLimitMax.min)} to ${n(rateLimitMax.max)}, \`--rate-window\` 1 second to\n24 hours, \`--daily\` ${n(refillAmount.min)} to ${n(refillAmount.max)})`
    );
  });

  it('puts migration 0001 before the code, which refuses to boot without it', () => {
    expect(section).toMatch(/\*\*Migration before code\.\*\* `packages\/auth\/drizzle\/0001_api_key\.sql`/);
    expect(existsSync(resolve(__dirname, '../../../packages/auth/drizzle/0001_api_key.sql'))).toBe(true);
    expect(section).toMatch(/refuses to boot\s+without it/);
    expect(doc).toMatch(/refuses to start when the auth database lacks `auth\.apikey`/);
  });
});

describe('self-hosting docs: the OpenAI-compatible endpoint needs a service key (#441)', () => {
  const section = doc.slice(doc.indexOf('### The OpenAI-compatible endpoint needs a service key (#441)'));

  it('says what the endpoint needs now, and points at the runbook for issuing a key', () => {
    expect(section.length).toBeGreaterThan(500);
    expect(section).toMatch(/no longer turns on with\s+one variable/);
    expect(section).toMatch(/\*\*A running `apps\/auth`\*\*/);
    expect(section).toMatch(/\*\*The `api` service user\*\*/);
    expect(section).toMatch(/\*\*An issued `api` key\*\* per client, made with the same script: one live key per client id/);
    expect(section).toMatch(/both the `source` and the\s+`client` of the threads the key makes/);
    expect(section).toMatch(/Without the `AUTH_\*` settings every request that carries\s+a bearer is `503` `auth_unavailable`/);
    expect(section).toContain('`docs/cutover/service-keys-runbook.md`, section "The `api` key"');
    // The command lines live in the runbook and RELEASE.md only.
    expect(doc).not.toMatch(/create-(?:service|key) (?:leaderboard|api)/);
  });

  it("states limits.ts's initial values and the route's cap as they are", () => {
    const initial = limits.API_KEY_INITIAL;
    expect(initial.rateLimitTimeWindow).toBe(60_000);
    expect(section).toContain(
      `(\`API_KEY_INITIAL\` in \`packages/auth/src/limits.ts\`: ${initial.rateLimitMax} per minute, ${initial.refillAmount.toLocaleString('en-US')} a day)`
    );
    const cap = DEFAULT_API_IP_RATE_LIMIT_PER_MINUTE;
    expect(section).toContain(`per-IP cap (${cap} a minute)`);
  });

  it('documents the service-wide per-IP cap: its variable, its rules, its exemptions and the X-Real-IP requirement', () => {
    const cap = DEFAULT_API_IP_RATE_LIMIT_PER_MINUTE;
    const capSection = doc.slice(doc.indexOf('### The per-IP cap on `apps/api` (#441)'));
    expect(capSection.length).toBeGreaterThan(500);
    expect(capSection).toContain(`| \`API_IP_RATE_LIMIT_PER_MINUTE\` | \`${cap}\` |`);
    expect(capSection).toMatch(/It only counts: it verifies no token and calls nothing/);
    for (const exempt of ['`GET /api/health`', 'CORS preflights', '`/api/v2/users/refresh_token`', '`/api/v2/mcp-complete`']) {
      expect(capSection, exempt).toContain(exempt);
    }
    expect(capSection).toContain(`{"detail": "${TOO_MANY_REQUESTS_DETAIL}"}`);
    expect(capSection).toMatch(/a request with no `X-Real-IP` is counted as\s+`127\.0\.0\.1`/);
    expect(capSection).toMatch(/\*\*Put `apps\/api` behind a proxy that sets\s+`X-Real-IP`/);
  });
});

describe('self-hosting docs: the env surface', () => {
  // Every variable apps/api's Zod schema reads is a documented one: a new
  // setting (MCP_COMPLETE_KEY_MODE, #314) cannot ship without its docs row.
  it('names every variable in the apps/api config schema', () => {
    const undocumented = Object.keys(envSchema.shape).filter((name) => !doc.includes(`\`${name}\``));
    expect(undocumented).toEqual([]);
  });

  // apps/auth's eight optional sign-in variables (#466): every GOOGLE_* or
  // APPLE_* name in its schema has a docs row. Older apps/auth variables are
  // not all documented here yet, so the check is scoped to this family.
  it('names every sign-in variable in the apps/auth config schema', () => {
    const signIn = Object.keys(authEnvSchema.shape).filter((name) => /^(GOOGLE|APPLE)_/.test(name));
    expect(signIn).toHaveLength(8);
    expect(signIn.filter((name) => !doc.includes(`\`${name}\``))).toEqual([]);
  });
});

describe('self-hosting docs: the app\'s sign-in ids (#466)', () => {
  // The client half of the env surface: every EXPO_PUBLIC_* the app's sign-in
  // code or its build config reads has a docs row. Both files are in this
  // package's turbo inputs, so a new name misses the cache and lands here.
  const frontend = resolve(__dirname, '../../frontend');
  const read = (rel: string) => readFileSync(resolve(frontend, rel), 'utf8');
  const names = (text: string) => [...text.matchAll(/process\.env\.(EXPO_PUBLIC_[A-Z0-9_]+)/g)].map((m) => m[1]);
  const signInNames = [...new Set([...names(read('lib/auth/providers/config.ts')), ...names(read('app.config.ts'))])].filter(
    (name) => name !== 'EXPO_PUBLIC_API_URL' && name !== 'EXPO_PUBLIC_AUTH_URL',
  );

  it('finds the four names the code reads', () => {
    expect([...signInNames].sort()).toEqual([
      'EXPO_PUBLIC_APPLE_SERVICES_ID',
      'EXPO_PUBLIC_APPLE_SIGN_IN',
      'EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID',
      'EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID',
    ]);
  });

  it('documents each in self-hosting.md, the env template and the runbook', () => {
    const runbook = readFileSync(resolve(__dirname, '../../../docs/social-sign-in-runbook.md'), 'utf8');
    const template = read('.env.local.example');
    for (const name of signInNames) {
      expect(doc, `${name} missing from docs/self-hosting.md`).toContain(`\`${name}\``);
      expect(runbook, `${name} missing from the runbook`).toContain(`\`${name}\``);
      expect(template, `${name} missing from .env.local.example`).toContain(name);
    }
  });

  it('the name scan matches a static read and ignores a dynamic one', () => {
    expect(names('process.env.EXPO_PUBLIC_X; process.env[`EXPO_PUBLIC_Y`]')).toEqual(['EXPO_PUBLIC_X']);
  });
});
