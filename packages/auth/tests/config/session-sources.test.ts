// Every way a session can be made, each with the rule that keeps it from an
// unproven password account (#483). The installed better-auth, its two plugin
// packages and our own source are searched for calls that make one, and the
// files found must be exactly the ones listed here: a library update or a
// change of ours that adds a way fails until somebody states its rule.
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { blockedAuthPaths, createAuth, type Auth } from '../../src/index';
import { drizzleFor, migrate, setAuthEnv } from '../helpers/auth-db';
import { BASE } from '../helpers/http';

const here = dirname(fileURLToPath(import.meta.url));
const REPO = join(here, '../../../..');

type Rule =
  /** Routes of this file that make a session, and why none goes to an unproven password account. */
  | { routes: string[]; rule: string }
  /** A plugin this service does not install. */
  | { notInstalled: string }
  /** The function itself, which makes nothing until one of the others calls it. */
  | { definition: true };

const LIBRARY: Record<string, Rule> = {
  'better-auth/api/routes/sign-in.mjs': {
    routes: ['/sign-in/email'],
    rule: 'requireEmailVerification: 403 after the password and before the session',
  },
  'better-auth/api/routes/sign-up.mjs': {
    routes: ['/sign-up/email'],
    rule: 'requireEmailVerification: no session for anybody at a sign-up',
  },
  'better-auth/oauth2/link-account.mjs': {
    routes: ['/sign-in/social', '/callback/:id'],
    rule: 'Google and Apple vouch for the address, and an existing password account is never joined; the callback is refused',
  },
  'better-auth/api/routes/update-user.mjs': { routes: ['/change-password'], rule: 'refused' },
  'better-auth/api/routes/email-verification.mjs': {
    routes: ['/verify-email'],
    rule: 'refused; and autoSignInAfterVerification is off',
  },
  'better-auth/plugins/admin/routes.mjs': { routes: ['/admin/impersonate-user'], rule: 'refused' },
  'better-auth/plugins/email-otp/routes.mjs': {
    routes: ['/email-otp/verify-email', '/sign-in/email-otp'],
    rule: 'autoSignInAfterVerification is off; sign-in by code is refused',
  },
  'better-auth/db/internal-adapter.mjs': { definition: true },
  'better-auth/plugins/anonymous/index.mjs': { notInstalled: 'anonymous' },
  'better-auth/plugins/device-authorization/routes.mjs': { notInstalled: 'device-authorization' },
  'better-auth/plugins/magic-link/index.mjs': { notInstalled: 'magic-link' },
  'better-auth/plugins/phone-number/routes.mjs': { notInstalled: 'phone-number' },
  'better-auth/plugins/siwe/index.mjs': { notInstalled: 'siwe' },
  'better-auth/plugins/test-utils/auth-helpers.mjs': { notInstalled: 'test-utils' },
  'better-auth/plugins/two-factor/session.mjs': { notInstalled: 'two-factor' },
  'better-auth/plugins/two-factor/verify-two-factor.mjs': { notInstalled: 'two-factor' },
  'better-auth/plugins/username/index.mjs': { notInstalled: 'username' },
};

/** Ours. None is a route of better-auth. */
const OURS: Record<string, string> = {
  'packages/auth/src/whatsapp.ts':
    'the WhatsApp exchange: accounts without a password, whose reserved address is never sent a code',
  'packages/auth/scripts/probes/library-probes.ts': 'a probe, run by hand against a throwaway database',
  'packages/auth/scripts/probes/exchange-lock-probe.ts': 'a probe, run by hand against a throwaway database',
};

/**
 * A call that makes a session, or a write to its table: better-auth's own
 * function, its adapter asked to create the model, drizzle's insert, or SQL.
 */
const MAKES_A_SESSION = [
  /\bcreateSession\s*\(/,
  /\bcreateSession\s*:/,
  /\bcreate(?:WithHooks)?\s*\(\s*\{\s*model:\s*["']session["']/,
  /\.insert\(\s*(?:\w+\.)?session\s*\)/,
  /\binsert\s+into\s+"?auth"?\s*\.\s*"?session"?[\s(]/i,
  /\bcopy\s+"?auth"?\s*\.\s*"?session"?[\s(]/i,
];
const makesASession = (source: string) => MAKES_A_SESSION.some((pattern) => pattern.test(source));

function filesUnder(root: string, extension: RegExp): string[] {
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const path = join(root, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : filesUnder(path, extension);
    return extension.test(entry.name) ? [path] : [];
  });
}

/** The files under `root` that make a session, named `<name>/<path>`. */
function found(name: string, root: string, extension: RegExp): { scanned: number; makers: string[] } {
  const files = filesUnder(root, extension);
  return {
    scanned: files.length,
    makers: files
      .filter((file) => makesASession(readFileSync(file, 'utf8')))
      .map((file) => `${name}/${relative(root, file).split(sep).join('/')}`)
      .sort(),
  };
}

/** The `dist` of an installed package, from this one's point of view. */
function distOf(name: string): string {
  const require = createRequire(import.meta.url);
  let dir = dirname(realpathSync(require.resolve(name)));
  while (!existsSync(join(dir, 'package.json'))) dir = dirname(dir);
  return join(dir, 'dist');
}

let client: PGlite;
let auth: Auth;
beforeAll(async () => {
  setAuthEnv(BASE, { emailVerificationRequired: true });
  client = await migrate();
  auth = createAuth(drizzleFor(client));
});
afterAll(async () => {
  setAuthEnv(BASE);
  await client?.close();
});

describe('the search', () => {
  it.each([
    ['better-auth calling its function', 'const session = await ctx.context.internalAdapter.createSession(user.id);'],
    ['its definition', '\t\tcreateSession: async (userId, dontRememberMe) => {'],
    ['the adapter asked for the model', 'await adapter.create({\n  model: "session",\n  data })'],
    ['drizzle', 'await tx\n    .insert(session)\n    .values({ token })'],
    ['drizzle, through the schema', 'db.insert(schema.session).values(row)'],
    ['SQL', 'INSERT INTO auth.session (token) VALUES ($1)'],
    ['quoted SQL', 'insert into "auth"."session" ("token") values ($1)'],
  ])('reports %s', (_what, source) => {
    expect(makesASession(source)).toBe(true);
  });

  it.each([
    ['a read', 'await ctx.context.internalAdapter.findSession(token);'],
    ['a deletion', 'await db.delete(session).where(eq(session.userId, userId));'],
    ['an id for one', 'const generatedId = ctx.generateId({ model: "session" });'],
    ['another table', 'INSERT INTO auth.session_log (at) VALUES (now())'],
    ['another insert', 'db.insert(schema.account).values(row)'],
  ])('leaves out %s', (_what, source) => {
    expect(makesASession(source)).toBe(false);
  });
});

describe('every way a session is made', () => {
  it('in better-auth and its two plugin packages, is in the list above', () => {
    const scans = [
      found('better-auth', distOf('better-auth'), /\.mjs$/),
      found('api-key', distOf('@better-auth/api-key'), /\.m?js$/),
      found('expo', distOf('@better-auth/expo'), /\.m?js$/),
    ];
    for (const { scanned } of scans) expect(scanned).toBeGreaterThan(0);
    expect(scans[0]?.scanned).toBeGreaterThan(100);
    expect(scans.flatMap((scan) => scan.makers)).toEqual(Object.keys(LIBRARY).sort());
  });

  it('in our own service and its scripts, is in the list above', () => {
    const scans = ['packages/auth/src', 'packages/auth/scripts', 'apps/auth/src', 'apps/auth/scripts'].map((root) =>
      found(root, join(REPO, root), /\.(ts|mjs|js|sql|sh)$/)
    );
    for (const { scanned } of scans) expect(scanned).toBeGreaterThan(0);
    expect(scans.flatMap((scan) => scan.makers).sort()).toEqual(Object.keys(OURS).sort());
  });
});

describe('the rules hold for this configuration', () => {
  const rules = Object.entries(LIBRARY);

  it('a route whose rule is "refused" is refused with verification required', () => {
    const refused = rules.flatMap(([, rule]) => ('routes' in rule && rule.rule.startsWith('refused') ? rule.routes : []));
    expect(refused).toEqual(['/change-password', '/verify-email', '/admin/impersonate-user']);
    expect(blockedAuthPaths(true)).toEqual(expect.arrayContaining([...refused, '/sign-in/email-otp']));
  });

  it('a plugin listed as not installed is not installed', () => {
    const installed = (auth.options.plugins as { id: string }[]).map((plugin) => plugin.id);
    for (const [, rule] of rules) if ('notInstalled' in rule) expect(installed).not.toContain(rule.notInstalled);
  });

  it('the two settings the open routes rest on', () => {
    expect(auth.options.emailAndPassword?.requireEmailVerification).toBe(true);
    expect(auth.options.emailVerification?.autoSignInAfterVerification).toBe(false);
    expect(auth.options.account?.accountLinking?.disableImplicitLinking).toBe(true);
  });
});
