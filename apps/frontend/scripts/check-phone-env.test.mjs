import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_API_URL, DEFAULT_AUTH_URL, resolveAuthUrl, resolveBaseUrl } from '@/lib/api/config';
import project from '../plugins/crash-reporting/project.json';
import { LEFT, REFUSED, STAGING_DEFAULTS, channelOf, checkCrashReporting, checkPhoneEnv } from './check-phone-env.mjs';

const API = 'EXPO_PUBLIC_API_URL';
const AUTH = 'EXPO_PUBLIC_AUTH_URL';
const STAGING = { [API]: 'https://api-staging.askansari.ai', [AUTH]: 'https://auth-staging.askansari.ai' };
const PRODUCTION = { [API]: 'https://api.askansari.ai', [AUTH]: 'https://auth.askansari.ai' };

/** A key of the committed Sentry project. */
const DSN = `https://abc@${project.ingest}/${project.id}`;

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

describe('crash reporting (#534)', () => {
  const ON = { EXPO_PUBLIC_SENTRY_DSN_NATIVE: DSN, EXPO_PUBLIC_ENVIRONMENT: 'staging' };

  it.each(Object.keys(REFUSED))('%s fails with a DSN, whatever its value, which is not shown', (name) => {
    const errors = checkCrashReporting({ ...ON, [name]: 'some-value' }, 'preview');
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain(name);
    expect(errors[0]).not.toContain('some-value');
    expect(checkCrashReporting({ [name]: 'true' }, 'preview')).toEqual([]);
    expect(checkCrashReporting({ ...ON, [name]: '' }, 'preview')).toEqual([]);
  });

  it("every variable that the installed SDK's build steps read is refused or left on purpose", () => {
    const sdk = ['scripts/sentry-xcode.sh', 'scripts/sentry-xcode-debug-files.sh', 'scripts/collect-modules.sh', 'sentry.gradle.kts']
      .map((file) => read(`node_modules/@sentry/react-native/${file}`))
      .join('\n');
    // What the scripts only set for themselves.
    const own = /_(?:PACKAGE_PATH|COMMAND_OUTPUT|DESTINATION_PATH|MESSAGE_POSTFIX|FILE_NAME)$/;
    const found = [...new Set(sdk.match(/(?<![A-Z_])SENTRY_[A-Z_]+/g))].filter((name) => !own.test(name));
    expect(found.sort()).toEqual([...Object.keys(REFUSED), ...Object.keys(LEFT)].sort());
  });

  it.each([
    ['production', 'production', true],
    ['production', 'staging', false],
    ['production', '', false],
    ['preview', 'staging', true],
    ['preview', 'production', false],
    ['preview', '', false],
    ['preview', 'Staging', false],
    ['development', 'development', true],
    ['development', 'production', false],
  ])('on the channel %s, the environment %j: %s', (channel, environment, passes) => {
    const errors = checkCrashReporting({ ...ON, EXPO_PUBLIC_ENVIRONMENT: environment }, channel);
    expect(errors).toHaveLength(passes ? 0 : 1);
    if (!passes) expect(errors[0]).toContain('EXPO_PUBLIC_ENVIRONMENT');
    expect(checkCrashReporting({ EXPO_PUBLIC_ENVIRONMENT: environment }, channel)).toEqual([]);
  });

  it.each(['https://sentry.io/42', 'made-up-credential', 'http://abc@example.org/1', 'https://abc@sentry.example:99999/42'])('a malformed DSN fails and is not shown: %s', (dsn) => {
    const errors = checkCrashReporting({ ...ON, EXPO_PUBLIC_SENTRY_DSN_NATIVE: dsn }, 'preview');
    expect(errors).toEqual(['EXPO_PUBLIC_SENTRY_DSN_NATIVE is not a Sentry DSN.']);
    expect(checkCrashReporting({ ...ON, EXPO_PUBLIC_SENTRY_DSN_NATIVE: ` ${ON.EXPO_PUBLIC_SENTRY_DSN_NATIVE}\n` }, 'preview')).toEqual([]);
  });

  const OWN = { SENTRY_ORG: 'own-org', SENTRY_PROJECT: 'own-app', SENTRY_URL: 'https://sentry.example/', SENTRY_DSN_PROJECT: 'sentry.example/7' };
  const OWN_DSN = { ...ON, EXPO_PUBLIC_SENTRY_DSN_NATIVE: 'https://abc@sentry.example/7' };

  it.each([
    ['another project on the same host', `https://abc@${project.ingest}/${Number(project.id) - 1}`],
    ['the same number on another host', `https://abc@o1.ingest.sentry.io/${project.id}`],
    ['the same number under a path', `https://abc@${project.ingest}/x/${project.id}`],
    ['another port', `https://abc@${project.ingest}:8443/${project.id}`],
    ["a self-hoster's, without their other values", OWN_DSN.EXPO_PUBLIC_SENTRY_DSN_NATIVE],
  ])('a DSN of another project fails and is not shown: %s', (_name, dsn) => {
    const errors = checkCrashReporting({ ...ON, EXPO_PUBLIC_SENTRY_DSN_NATIVE: dsn }, 'preview');
    expect(errors).toEqual([expect.stringMatching(/^EXPO_PUBLIC_SENTRY_DSN_NATIVE is of another Sentry project/)]);
    expect(errors[0]).not.toContain(dsn);
  });

  it("a self-hoster names their own project by four values, and the DSN must be of it", () => {
    expect(checkCrashReporting({ ...OWN_DSN, ...OWN }, 'preview')).toEqual([]);
    expect(checkCrashReporting({ ...ON, ...OWN }, 'preview')).toHaveLength(1);
    expect(checkCrashReporting(OWN, 'preview')).toEqual([]);
  });

  it.each(Object.keys(OWN))('%s alone fails, and so do the others without it', (name) => {
    const others = { ...OWN, [name]: ' ' };
    for (const some of [{ [name]: OWN[name] }, others]) {
      const errors = checkCrashReporting({ ...ON, ...some }, 'preview');
      expect(errors).toEqual([expect.stringMatching(/^SENTRY_ORG, SENTRY_PROJECT, SENTRY_URL and SENTRY_DSN_PROJECT go together/)]);
      for (const value of Object.values(OWN)) expect(errors[0]).not.toContain(value);
    }
  });

  it.each(['http://sentry.example/', 'http://127.0.0.1.example/', 'http://localhost/', 'ftp://sentry.example/', 'sentry.example', 'https://user:made-up@sentry.example/'])(
    'the token is not sent to %s, which is not shown',
    (url) => {
      const errors = checkCrashReporting({ ...OWN_DSN, ...OWN, SENTRY_URL: url }, 'preview');
      expect(errors).toEqual([expect.stringMatching(/^SENTRY_URL must be an address that begins with https:/)]);
      expect(errors[0]).not.toContain(url);
      expect(checkCrashReporting({ ...OWN_DSN, ...OWN, SENTRY_URL: 'http://127.0.0.1:9000/' }, 'preview')).toEqual([]);
    },
  );

  it('an update needs its token; a build finds out itself', () => {
    expect(checkCrashReporting(ON, 'preview', { update: true })).toEqual([expect.stringMatching(/^SENTRY_AUTH_TOKEN is not set/)]);
    expect(checkCrashReporting({ ...ON, SENTRY_AUTH_TOKEN: 'made-up' }, 'preview', { update: true })).toEqual([]);
    expect(checkCrashReporting(ON, 'preview')).toEqual([]);
    expect(checkCrashReporting({}, 'preview', { update: true })).toEqual([]);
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

    it('fails for a DSN of another project, unprinted', () => {
      const dsn = `https://abc@${project.ingest}/42`;
      const other = build('preview', { EXPO_PUBLIC_SENTRY_DSN_NATIVE: dsn, EXPO_PUBLIC_ENVIRONMENT: 'staging' });
      expect(other.status).toBe(1);
      expect(other.stdout + other.stderr).not.toContain(dsn);
    });

    it('fails when an upload to Sentry is turned off', () => {
      const env = { ...PRODUCTION, EXPO_PUBLIC_SENTRY_DSN_NATIVE: DSN, EXPO_PUBLIC_ENVIRONMENT: 'production' };
      expect(build('production', env).status).toBe(0);
      const off = build('production', { ...env, SENTRY_DISABLE_AUTO_UPLOAD: 'true' });
      expect(off.status).toBe(1);
      expect(off.stderr).toContain('SENTRY_DISABLE_AUTO_UPLOAD is set');
    });

    it('fails for a malformed DSN, unprinted, before anything is installed', () => {
      const wrong = build('preview', { EXPO_PUBLIC_SENTRY_DSN_NATIVE: 'made-up-credential', EXPO_PUBLIC_ENVIRONMENT: 'staging' });
      expect(wrong.status).toBe(1);
      expect(wrong.stderr).toContain('EXPO_PUBLIC_SENTRY_DSN_NATIVE is not a Sentry DSN');
      expect(wrong.stdout + wrong.stderr).not.toContain('made-up-credential');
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
    const [check, unknown, update, withoutReports] = jobs.split(/^ {2}(?:crash_reporting_unknown|update|update_without_crash_reporting):$/m);
    const command = /^ +run: (node scripts\/check-phone-env\.mjs .+)$/m.exec(check)?.[1] ?? 'exit 99';

    it('reads the same EAS environment as the publish, which waits for it', () => {
      const environment = /^ {4}environment: \$\{\{ inputs\.channel \}\}$/m;
      expect(check).toMatch(/^ {2}check_addresses:$/m);
      expect(check).toMatch(environment);
      expect(check).toMatch(/^ {6}UPDATE_CHANNEL: \$\{\{ inputs\.channel \}\}$/m);
      expect(check).not.toMatch(/^ +if:/m);
      for (const publish of [update, withoutReports]) {
        expect(publish).toMatch(environment);
        expect(publish).toMatch(/^ {4}needs: \[check_addresses\]$/m);
        expect(publish).toMatch(/^ {6}channel: \$\{\{ inputs\.channel \}\}$/m);
      }
      expect(jobs.match(/^ {4}type: update$/gm)).toHaveLength(2);
    });

    it('publishes once: with the upload when crash reporting is on, and without it when it is off (#534)', () => {
      const condition = (state) => `    if: \${{ needs.check_addresses.outputs.crash_reporting == '${state}' }}\n`;
      expect(update).toContain(condition('on'));
      expect(update).toMatch(/^ {6}upload_sentry_sourcemaps: true$/m);
      expect(withoutReports).toContain(condition('off'));
      expect(withoutReports).toMatch(/^ {6}upload_sentry_sourcemaps: false$/m);
      expect(check).toContain('      crash_reporting: ${{ steps.crash_reporting.outputs.state }}\n');
      const step = /^ +id: crash_reporting\n +run: (.+)$/m.exec(check)?.[1] ?? 'exit 99';
      // EAS runs a step in bash, where its set-output is a command.
      const bash = (before, env) =>
        spawnSync('bash', ['-c', `set-output() { echo "$1=$2"; }\n${before}${step}`], { cwd: ROOT, env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' });
      const state = (env) => bash('', env);
      expect(state({}).stdout).toBe('state=off\n');
      // What the old app may have left there changes nothing.
      expect(state({ SENTRY_ORG: 'old-org', SENTRY_PROJECT: 'old-app', SENTRY_AUTH_TOKEN: 'made-up', EXPO_PUBLIC_SENTRY_DSN: DSN }).stdout).toBe('state=off\n');
      expect(state({ EXPO_PUBLIC_SENTRY_DSN_NATIVE: DSN }).stdout).toBe('state=on\n');
      // A check that cannot run fails its job, and nothing is published.
      expect(bash('node() { return 1; }\n', {})).toMatchObject({ status: 1, stdout: '' });
    });

    it('what a report may contain is tested before either publish, on the commit that is published', () => {
      const steps = [...check.matchAll(/^ {6}- (?:name: .+\n(?: {8}id: .+\n)? {8}run|uses): (.+)$/gm)].map(([, step]) => step);
      const tests = steps.find((step) => step.includes('vitest')) ?? '';
      const files = tests.split(' run ')[1]?.split(' ') ?? [];
      expect(steps.slice(0, 4)).toEqual(['eas/checkout', command, 'eas/install_node_modules', tests]);
      // The switches, the scrub with its markers, the configuration and the gate; no scope; the SDK's version.
      expect(files).toEqual(['lib/sentry', 'tests/sentry-imports.test.ts', 'tests/sentry-fields.test.ts']);
      for (const file of ['phone-client', 'scrub', 'config', 'transport']) read(`lib/sentry/${file}.test.ts`);
      expect(tests.split(' ').slice(0, 3)).toEqual(['node', 'node_modules/vitest/vitest.mjs', 'run']);
    });

    it('fails when it is neither on nor off, instead of ending well with nothing published', () => {
      const state = 'needs.check_addresses.outputs.crash_reporting';
      expect(unknown).toContain(`    if: \${{ ${state} != 'on' && ${state} != 'off' }}\n`);
      expect(unknown).toMatch(/^ {4}needs: \[check_addresses\]$/m);
      const step = /^ {8}run: (.+)$/m.exec(unknown)?.[1] ?? 'exit 0';
      expect(shell(step, {})).toMatchObject({ status: 1, stdout: expect.stringContaining('Nothing was published') });
    });

    it('with a DSN and no token, it fails before anything is published', () => {
      const env = { UPDATE_CHANNEL: 'preview', EXPO_PUBLIC_SENTRY_DSN_NATIVE: DSN, EXPO_PUBLIC_ENVIRONMENT: 'staging' };
      const result = shell(command, env);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('SENTRY_AUTH_TOKEN is not set');
      expect(shell(command, { ...env, SENTRY_AUTH_TOKEN: 'made-up' }).status).toBe(0);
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
