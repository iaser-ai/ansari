/**
 * Build guard for phone builds and over-the-air updates (#529):
 *
 *   node scripts/check-phone-env.mjs                     a build, by EAS_BUILD_PROFILE
 *   node scripts/check-phone-env.mjs --channel <channel> an update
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
 *   - With EXPO_PUBLIC_SENTRY_DSN_NATIVE, nothing may turn off an upload of
 *     source maps or symbols, or let one fail (#534): the build would pass, and
 *     its crash reports could not be read.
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

/** The defaults of `lib/api/config.ts`; a test keeps the two equal. */
export const STAGING_DEFAULTS = {
  EXPO_PUBLIC_API_URL: `https://${STAGING_API_HOST}`,
  EXPO_PUBLIC_AUTH_URL: `https://${STAGING_AUTH_HOST}`,
};

const PRODUCTION = {
  EXPO_PUBLIC_API_URL: `https://${PRODUCTION_API_HOST}`,
  EXPO_PUBLIC_AUTH_URL: `https://${PRODUCTION_AUTH_HOST}`,
};

/** What the Sentry SDK's build steps read to skip an upload or to accept a failed one. */
export const UPLOAD_SWITCHES = [
  'SENTRY_ALLOW_FAILURE',
  'SENTRY_DISABLE_AUTO_UPLOAD',
  'SENTRY_DISABLE_NATIVE_DEBUG_UPLOAD',
  'SENTRY_DISABLE_XCODE_DEBUG_UPLOAD',
];

/**
 * @param {Record<string, string | undefined>} env
 * @returns {string[]}
 */
export function checkUploads(env) {
  if (!env.EXPO_PUBLIC_SENTRY_DSN_NATIVE?.trim()) return [];
  return UPLOAD_SWITCHES.filter((name) => env[name]?.trim()).map(
    (name) => `${name} is set. With EXPO_PUBLIC_SENTRY_DSN_NATIVE every upload must happen. Remove it from the EAS environment.`,
  );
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
  throw new Error('usage: check-phone-env.mjs [--channel <channel>]');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  let channel = '';
  let errors;
  try {
    channel = requestedChannel(process.argv.slice(2), process.env);
    errors = [...checkPhoneEnv(process.env, channel), ...checkUploads(process.env)];
  } catch (error) {
    errors = [error.message];
  }
  if (errors.length > 0) {
    for (const error of errors) console.error(`check-phone-env: ${error}`);
    process.exit(1);
  }
  console.log(`check-phone-env: ok for the channel "${channel}"`);
}
