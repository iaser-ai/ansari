import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_API_URL, DEFAULT_AUTH_URL, resolveAuthUrl, resolveBaseUrl } from '@/lib/api/config';
import { STAGING_DEFAULTS, UPLOAD_SWITCHES, channelOf, checkPhoneEnv, checkUploads } from './check-phone-env.mjs';

const API = 'EXPO_PUBLIC_API_URL';
const AUTH = 'EXPO_PUBLIC_AUTH_URL';
const STAGING = { [API]: 'https://api-staging.askansari.ai', [AUTH]: 'https://auth-staging.askansari.ai' };
const PRODUCTION = { [API]: 'https://api.askansari.ai', [AUTH]: 'https://auth.askansari.ai' };

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const easJson = JSON.parse(read('eas.json'));

afterEach(() => vi.unstubAllEnvs());

describe('the production channel', () => {
  const check = (env) => checkPhoneEnv(env, 'production');

  it('passes the production pair, with or without a trailing slash', () => {
    expect(check(PRODUCTION)).toEqual([]);
    expect(check({ [API]: `${PRODUCTION[API]}/`, [AUTH]: ` ${PRODUCTION[AUTH]}/\n` })).toEqual([]);
  });

  it.each([API, AUTH])('fails when %s is unset or empty, naming it', (name) => {
    for (const value of [undefined, '', '   ']) {
      const errors = check({ ...PRODUCTION, [name]: value });
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatch(new RegExp(`^${name} is unset or empty`));
    }
  });

  it('names both when both are unset', () => {
    expect(check({})).toHaveLength(2);
  });

  it('fails when both are staging, a pair the web check accepts', () => {
    expect(check(STAGING)).toHaveLength(2);
  });

  it.each([
    [API, STAGING[API]],
    [AUTH, STAGING[AUTH]],
    [API, 'http://api.askansari.ai'],
    [AUTH, 'http://auth.askansari.ai'],
    [API, 'https://api.askansari.ai:8443'],
    [AUTH, 'https://auth.askansari.ai:8443'],
    [API, 'https://api.askansari.ai/v2'],
    [AUTH, 'https://auth.askansari.ai/api'],
    [AUTH, 'https://auth.askansari.ai/?x=1'],
    [AUTH, 'https://user@auth.askansari.ai'],
    [AUTH, 'https://auth.askansari.ai.example.com'],
    [AUTH, 'auth.askansari.ai'],
    // The web check accepts this second production domain; a store build does not.
    [API, 'https://api-35.ansari.chat'],
  ])('fails %s=%s, naming the variable and the address wanted', (name, value) => {
    const errors = check({ ...PRODUCTION, [name]: value });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBe(`${name} must be exactly ${PRODUCTION[name]} on the channel "production".`);
  });

  it('holds an unknown channel to the same rule', () => {
    expect(checkPhoneEnv(STAGING, 'prodution')).toHaveLength(2);
    expect(checkPhoneEnv({}, '')).toHaveLength(2);
  });

  it('what passes is what the app then uses', () => {
    vi.stubEnv(API, ` ${PRODUCTION[API]}//`);
    vi.stubEnv(AUTH, `${PRODUCTION[AUTH]}/ `);
    expect(check(process.env)).toEqual([]);
    expect([resolveBaseUrl(), resolveAuthUrl()]).toEqual([PRODUCTION[API], PRODUCTION[AUTH]]);
  });
});

describe.each(['development', 'preview'])('the %s channel', (channel) => {
  const check = (env) => checkPhoneEnv(env, channel);

  it('keeps the staging defaults when nothing is set', () => {
    expect(check({})).toEqual([]);
    expect(check({ [API]: '', [AUTH]: '  ' })).toEqual([]);
  });

  it('passes a whole pair, and a staging value next to a default', () => {
    for (const env of [STAGING, PRODUCTION, { [API]: STAGING[API] }, { [AUTH]: STAGING[AUTH] }]) {
      expect(check(env)).toEqual([]);
    }
  });

  it.each([
    ['production api, staging auth', { ...STAGING, [API]: PRODUCTION[API] }],
    ['staging api, production auth', { ...STAGING, [AUTH]: PRODUCTION[AUTH] }],
    ['production api, auth unset', { [API]: PRODUCTION[API] }],
    ['production auth, api unset', { [AUTH]: PRODUCTION[AUTH] }],
    ['production auth, api empty', { [API]: '', [AUTH]: PRODUCTION[AUTH] }],
  ])('fails a mixed pair: %s', (_label, env) => {
    const errors = check(env);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('name different environments');
  });

  it('fails a value that is not a URL', () => {
    expect(check({ [API]: 'api.askansari.ai:443' })).toHaveLength(1);
  });
});

describe('a rejected value never reaches the log', () => {
  const SECRET = 'pasted-credential';

  it.each([
    ['production', { ...PRODUCTION, [AUTH]: SECRET }],
    ['production', { ...PRODUCTION, [API]: `https://${SECRET}@api.askansari.ai` }],
    ['preview', { [AUTH]: SECRET }],
    // A mixed pair whose production half carries the credential.
    ['preview', { [AUTH]: `https://${SECRET}@auth.askansari.ai` }],
  ])('%s, %j', (channel, env) => {
    const errors = checkPhoneEnv(env, channel);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/EXPO_PUBLIC_(API|AUTH)_URL/);
    expect(errors[0]).not.toContain(SECRET);
  });
});

it("the staging defaults are lib/api/config.ts's own", () => {
  expect(STAGING_DEFAULTS).toEqual({ [API]: DEFAULT_API_URL, [AUTH]: DEFAULT_AUTH_URL });
});

describe('channelOf', () => {
  it("reads every profile's channel from eas.json, through `extends`", () => {
    expect(Object.fromEntries(Object.keys(easJson.build).map((name) => [name, channelOf(easJson, name)]))).toEqual({
      development: 'development',
      preview: 'preview',
      'preview-simulator': 'preview',
      'production-internal': 'production',
      production: 'production',
    });
  });

  it.each([undefined, '', 'store', 'constructor'])('fails for the profile %j', (profile) => {
    expect(() => channelOf(easJson, profile)).toThrow(/no update channel/);
  });

  it('fails for a profile without a channel, and for a loop', () => {
    expect(() => channelOf({ build: { a: {} } }, 'a')).toThrow(/no update channel/);
    expect(() => channelOf({ build: { a: { extends: 'b' }, b: { extends: 'a' } } }, 'a')).toThrow(/no update channel/);
  });
});

describe('the uploads to Sentry', () => {
  const DSN = { EXPO_PUBLIC_SENTRY_DSN_NATIVE: 'https://abc@example.org/1' };

  it.each(UPLOAD_SWITCHES)('%s fails with a DSN, whatever its value, which is not shown', (name) => {
    const errors = checkUploads({ ...DSN, [name]: 'some-value' });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain(name);
    expect(errors[0]).not.toContain('some-value');
    expect(checkUploads({ [name]: 'true' })).toEqual([]);
    expect(checkUploads({ ...DSN, [name]: '' })).toEqual([]);
  });

  it('every switch that the installed SDK reads is on the list', () => {
    const sdk = ['scripts/sentry-xcode.sh', 'scripts/sentry-xcode-debug-files.sh', 'sentry.gradle.kts']
      .map((file) => read(`node_modules/@sentry/react-native/${file}`))
      .join('\n');
    const found = [...new Set(sdk.match(/\bSENTRY_(?:ALLOW|DISABLE|SKIP)_\w+/g))];
    expect(found).toContain('SENTRY_DISABLE_AUTO_UPLOAD');
    expect(found.filter((name) => !UPLOAD_SWITCHES.includes(name))).toEqual([]);
  });
});

describe('where it runs on EAS', () => {
  const shell = (command, env) =>
    spawnSync('sh', ['-c', command], { cwd: ROOT, env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' });

  describe("a build: package.json's eas-build-pre-install", () => {
    const hook = JSON.parse(read('package.json')).scripts['eas-build-pre-install'];
    const build = (profile, env) => shell(hook, { EAS_BUILD_PROFILE: profile, ...env });

    it.each(['production', 'production-internal'])('%s: fails unset and staging, passes production', (profile) => {
      const unset = build(profile, {});
      expect(unset.status).toBe(1);
      expect(unset.stderr).toContain(`check-phone-env: ${API} is unset or empty`);
      expect(unset.stderr).toContain(`check-phone-env: ${AUTH} is unset or empty`);
      expect(build(profile, STAGING).status).toBe(1);
      const ok = build(profile, PRODUCTION);
      expect(ok.stdout).toContain('check-phone-env: ok for the channel "production"');
      expect(ok.status).toBe(0);
    });

    it.each(['development', 'preview', 'preview-simulator'])('%s: passes unset, fails a mixed pair', (profile) => {
      expect(build(profile, {}).status).toBe(0);
      expect(build(profile, { [AUTH]: PRODUCTION[AUTH] }).status).toBe(1);
    });

    it('fails when an upload to Sentry is turned off', () => {
      const env = { ...PRODUCTION, EXPO_PUBLIC_SENTRY_DSN_NATIVE: 'https://abc@example.org/1' };
      expect(build('production', env).status).toBe(0);
      const off = build('production', { ...env, SENTRY_DISABLE_AUTO_UPLOAD: 'true' });
      expect(off.status).toBe(1);
      expect(off.stderr).toContain('SENTRY_DISABLE_AUTO_UPLOAD is set');
    });

    it('fails without a profile, even with the production pair', () => {
      const result = shell(hook, PRODUCTION);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('no update channel in eas.json');
    });
  });

  describe('an update: the job the publish needs', () => {
    const workflow = read('.eas/workflows/update.yml');
    const jobs = workflow.slice(workflow.indexOf('\njobs:\n'));
    const [check, update] = jobs.split(/^ {2}update:$/m);
    const command = /^ +run: (node scripts\/check-phone-env\.mjs .+)$/m.exec(check)?.[1] ?? 'exit 99';

    it('reads the same EAS environment as the publish, which waits for it', () => {
      const environment = /^ {4}environment: \$\{\{ inputs\.channel \}\}$/m;
      expect(check).toMatch(/^ {2}check_addresses:$/m);
      expect(check).toMatch(environment);
      expect(check).toMatch(/^ {6}UPDATE_CHANNEL: \$\{\{ inputs\.channel \}\}$/m);
      expect(check).not.toMatch(/^ +if:/m);
      expect(update).toMatch(environment);
      expect(update).toMatch(/^ {4}needs: \[check_addresses\]$/m);
      expect(update).toMatch(/^ {6}channel: \$\{\{ inputs\.channel \}\}$/m);
    });

    it('fails unset and staging on production, and keeps the defaults on preview', () => {
      expect(shell(command, { UPDATE_CHANNEL: 'production' }).status).toBe(1);
      expect(shell(command, { UPDATE_CHANNEL: 'production', ...STAGING }).status).toBe(1);
      expect(shell(command, { UPDATE_CHANNEL: 'production', ...PRODUCTION }).status).toBe(0);
      expect(shell(command, { UPDATE_CHANNEL: 'preview' }).status).toBe(0);
    });

    it('fails when the channel does not arrive', () => {
      const result = shell(command, PRODUCTION);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('usage:');
    });
  });
});
