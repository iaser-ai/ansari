/**
 * Build guard for phone builds and over-the-air updates (#529):
 *
 *   node scripts/check-phone-env.mjs                     a build, by EAS_BUILD_PROFILE
 *   node scripts/check-phone-env.mjs --channel <channel> an update
 *   node scripts/check-phone-env.mjs --crash-reporting   prints on or off: whether there is a DSN
 *
 * `EXPO_PUBLIC_API_URL` and `EXPO_PUBLIC_AUTH_URL` are baked into the bundle,
 * and unset they fall back to STAGING (`lib/api/config.ts`), so a store build
 * without them would succeed and talk to staging.
 *
 *   - For the `production` channel (the `production` and `production-internal`
 *     profiles in eas.json, and updates) each must be exactly the production
 *     address. Scheme, port and path count: a host name alone would let
 *     `http://` through.
 *   - For `development` and `preview` the staging defaults apply first, then
 *     the pair is checked: one set to production with the other unset is a
 *     mixed pair, and fails.
 *   - Any other channel is held to the production rule, and a build whose
 *     profile is not known fails: the check never passes by not recognising
 *     what it is given.
 *   - With EXPO_PUBLIC_SENTRY_DSN_NATIVE (#534), nothing may turn off or change
 *     an upload of source maps or symbols, or let one fail; the uploads and the
 *     DSN are of the one Sentry project whose rules are known; the environment is `production` on the production channel
 *     and only there; and an update needs its upload token before it is
 *     published.
 *   - No message shows a rejected value: a credential pasted into the wrong
 *     variable would land in the build log.
 *
 * It runs on EAS, where the EAS environment's values are: for a build, as the
 * `eas-build-pre-install` hook in package.json; for an update, as the job the
 * publish needs (`.eas/workflows/update.yml`). The GitHub runner that only
 * dispatches does not have those values, so nothing is checked there. An
 * `eas update` typed by hand does not go through the workflow, so nothing
 * checks it (RELEASE.md: the workflow is the only supported path).
 *
 * Plain Node, no dependencies: it runs before the install.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  PRODUCTION_API_HOST,
  PRODUCTION_AUTH_HOST,
  STAGING_API_HOST,
  STAGING_AUTH_HOST,
  addressProblems,
} from './check-web-env.mjs';
import { ENVIRONMENTS, isDsn, isEnvironment } from '../lib/sentry/dsn.js';
import { requireOwnDsn } from '../plugins/crash-reporting/sentry-project.js';

/** The defaults of `lib/api/config.ts`; a test keeps the two equal. */
export const STAGING_DEFAULTS = {
  EXPO_PUBLIC_API_URL: `https://${STAGING_API_HOST}`,
  EXPO_PUBLIC_AUTH_URL: `https://${STAGING_AUTH_HOST}`,
};

const PRODUCTION = {
  EXPO_PUBLIC_API_URL: `https://${PRODUCTION_API_HOST}`,
  EXPO_PUBLIC_AUTH_URL: `https://${PRODUCTION_AUTH_HOST}`,
};

/**
 * What the Sentry SDK's build steps read that could skip an upload, accept a
 * failed one, or change what is uploaded. None may be set with a DSN.
 */
export const REFUSED = {
  SENTRY_ALLOW_FAILURE: 'accepts a failed upload',
  SENTRY_DISABLE_AUTO_UPLOAD: 'skips every upload',
  SENTRY_DISABLE_NATIVE_DEBUG_UPLOAD: 'skips the Android symbols',
  SENTRY_DISABLE_XCODE_DEBUG_UPLOAD: 'skips the iOS symbols',
  SENTRY_DSYM_WAIT_ENABLED: "can upload before the app's own iOS symbols are ready",
  SENTRY_INCLUDE_NATIVE_SOURCES: 'uploads native source files',
  SENTRY_CLI_EXTRA_ARGS: 'can change any upload',
  SENTRY_CLI_DEBUG_FILES_UPLOAD_EXTRA_ARGS: 'can change the upload of symbols',
  SENTRY_CLI_RN_XCODE_EXTRA_ARGS: 'can change the upload of source maps',
  SENTRY_CLI_EXECUTABLE: 'runs another upload tool',
  SENTRY_COLLECT_MODULES: 'runs another script in the build',
  SENTRY_PROPERTIES: 'names another Sentry project or token',
  SENTRY_DOTENV_PATH: 'reads settings from another file',
  SENTRY_PROJECT_ROOT: 'reads settings from another folder',
  SENTRY_OPTIONS_FILE_PATH: 'puts other SDK options into the app',
};

/** The rest of what they read, and why each may be set. */
export const LEFT = {
  SENTRY_AUTH_TOKEN: 'the token itself',
  SENTRY_COPY_OPTIONS_FILE: 'the app has no such file',
  SENTRY_ENVIRONMENT: 'changes only that file',
  SENTRY_RELEASE: 'that file, and a label on the source map, which is matched by debug id',
  SENTRY_DIST: 'the same',
  SENTRY_DSYM_DEBUG: 'prints more',
  SENTRY_DSYM_WAIT_INTERVAL: "how long to wait; the step fails without the app's own symbols",
  SENTRY_DSYM_WAIT_MAX_ATTEMPTS: 'the same',
};

const reports = (env) => Boolean(env.EXPO_PUBLIC_SENTRY_DSN_NATIVE?.trim());

/**
 * The crash reporting values (#534); none is needed or checked without a DSN.
 * An update also needs its token here: its own job would find out only after
 * the update is published.
 *
 * @param {Record<string, string | undefined>} env
 * @param {string} channel
 * @param {{ update?: boolean }} [options]
 * @returns {string[]}
 */
export function checkCrashReporting(env, channel, { update = false } = {}) {
  if (!reports(env)) return [];
  const errors = Object.entries(REFUSED)
    .filter(([name]) => env[name]?.trim())
    .map(([name, why]) => `${name} is set. It ${why}, so it may not be set with EXPO_PUBLIC_SENTRY_DSN_NATIVE. Remove it from the EAS environment.`);
  const dsn = env.EXPO_PUBLIC_SENTRY_DSN_NATIVE.trim();
  if (!isDsn(dsn)) errors.push('EXPO_PUBLIC_SENTRY_DSN_NATIVE is not a Sentry DSN.');
  else {
    try {
      requireOwnDsn(dsn, env);
    } catch (error) {
      errors.push(error.message);
    }
  }
  const environment = (env.EXPO_PUBLIC_ENVIRONMENT ?? '').trim();
  if (!isEnvironment(environment)) {
    errors.push(`With EXPO_PUBLIC_SENTRY_DSN_NATIVE set, EXPO_PUBLIC_ENVIRONMENT must be one of: ${ENVIRONMENTS.join(', ')}.`);
  } else if ((environment === 'production') !== (channel === 'production')) {
    errors.push(
      channel === 'production'
        ? 'EXPO_PUBLIC_ENVIRONMENT must be production on the channel "production".'
        : `EXPO_PUBLIC_ENVIRONMENT must not be production on the channel "${channel}".`,
    );
  }
  if (update && !env.SENTRY_AUTH_TOKEN?.trim()) {
    errors.push('SENTRY_AUTH_TOKEN is not set, or cannot be read by this job. The update was not published: its source maps could not be uploaded.');
  }
  return errors;
}

const STAGING_CHANNELS = ['development', 'preview'];

/**
 * The update channel of an eas.json build profile, following `extends`.
 *
 * @param {{ build?: Record<string, { channel?: string, extends?: string }> }} easJson
 * @param {string | undefined} profile
 * @returns {string}
 */
export function channelOf(easJson, profile) {
  const seen = new Set();
  for (let name = profile; name && !seen.has(name); name = easJson.build[name].extends) {
    seen.add(name);
    if (!Object.hasOwn(easJson.build ?? {}, name)) break;
    if (easJson.build[name].channel) return easJson.build[name].channel;
  }
  throw new Error(`no update channel in eas.json for the build profile ${JSON.stringify(profile ?? '')}.`);
}

/**
 * Check the addresses for one update channel. Returns the list of problems;
 * empty means the build or update may proceed.
 *
 * @param {Record<string, string | undefined>} env
 * @param {string} channel
 * @returns {string[]}
 */
export function checkPhoneEnv(env, channel) {
  if (STAGING_CHANNELS.includes(channel)) {
    const effective = {};
    for (const [name, fallback] of Object.entries(STAGING_DEFAULTS)) {
      effective[name] = env[name]?.trim() || fallback;
    }
    return addressProblems(effective, { showValues: false });
  }
  const errors = [];
  for (const [name, wanted] of Object.entries(PRODUCTION)) {
    // Trimmed as `lib/api/config.ts` does, so what passes is what the app uses.
    const value = (env[name] ?? '').trim();
    if (!value) {
      errors.push(`${name} is unset or empty. Set it to ${wanted} in the EAS environment "production".`);
    } else if (value.replace(/\/+$/, '') !== wanted) {
      errors.push(`${name} must be exactly ${wanted} on the channel "${channel}".`);
    }
  }
  return errors;
}

/** The channel the command line or the EAS build names. */
function requestedChannel(args, env) {
  if (args.length === 0) {
    const easJson = JSON.parse(readFileSync(new URL('../eas.json', import.meta.url), 'utf8'));
    return channelOf(easJson, env.EAS_BUILD_PROFILE);
  }
  if (args.length === 2 && args[0] === '--channel' && args[1]) return args[1];
  throw new Error('usage: check-phone-env.mjs [--channel <channel> | --crash-reporting]');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--crash-reporting') {
    console.log(reports(process.env) ? 'on' : 'off');
    process.exit(0);
  }
  let channel = '';
  let errors;
  try {
    channel = requestedChannel(args, process.env);
    errors = [...checkPhoneEnv(process.env, channel), ...checkCrashReporting(process.env, channel, { update: args.length > 0 })];
  } catch (error) {
    errors = [error.message];
  }
  if (errors.length > 0) {
    for (const error of errors) console.error(`check-phone-env: ${error}`);
    process.exit(1);
  }
  console.log(`check-phone-env: ok for the channel "${channel}"`);
}
