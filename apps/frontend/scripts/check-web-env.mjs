/**
 * Build guard for the web image (#317), run by `Dockerfile.web` before
 * `build:web`:
 *
 *   node scripts/check-web-env.mjs
 *
 * `EXPO_PUBLIC_API_URL` and `EXPO_PUBLIC_AUTH_URL` are baked into the bundle
 * at export time. Unset, `lib/api/config.ts` falls back to the STAGING hosts,
 * so a production image built without them would build, deploy green, and
 * sign real users in against staging. This turns that into a build failure.
 *
 *   - Both are required in EVERY environment (no production flag: a flag is a
 *     check that passes by never being set). Staging sets its staging values.
 *   - Each must be an http(s) URL with a host. (`new URL` alone is not
 *     enough: `api.askansari.ai:443` parses, as scheme `api.askansari.ai:`
 *     with an empty host, and would slip past the pair check.)
 *   - A production api host and the production auth host only come as a
 *     pair: one without the other fails, showing both values.
 *   - Error reporting (#468) is optional. With EXPO_PUBLIC_SENTRY_DSN set, it
 *     must be a DSN, EXPO_PUBLIC_ENVIRONMENT must be one of the three names,
 *     and `production` must go with a production api host, both ways. The app
 *     itself would only stay silent on a wrong value (`lib/sentry/config.ts`).
 *
 * Phone builds and over-the-air updates have their own guard,
 * `check-phone-env.mjs` (#529), which uses the address rules below.
 *
 * Plain Node, no dependencies: the image installs with
 * `--filter ansari-frontend`, so root devDependencies are absent.
 */
import { fileURLToPath } from 'node:url';

/** The production api host a store build uses; it accepts no other (`check-phone-env.mjs`). */
export const PRODUCTION_API_HOST = 'api.askansari.ai';
/** Both domains of the production `backend` service (docs/cutover/deploy-guide.md). */
export const PRODUCTION_API_HOSTS = [PRODUCTION_API_HOST, 'api-35.ansari.chat'];
export const PRODUCTION_AUTH_HOST = 'auth.askansari.ai';
/**
 * The staging API's host. A web bundle built against it shows languages
 * whose translations are still drafts (#499, `lib/i18n/drafts-rule.ts`,
 * whose own constant a test keeps equal to this one).
 */
export const STAGING_API_HOST = 'api-staging.askansari.ai';
export const STAGING_AUTH_HOST = 'auth-staging.askansari.ai';

/** The rules of `lib/sentry/config.ts`; a test keeps the two equal. */
const ENVIRONMENTS = ['development', 'staging', 'production'];
const DSN = /^(?:https:\/\/[A-Za-z0-9]+@[A-Za-z0-9.-]+|http:\/\/[A-Za-z0-9]+@(?:localhost|127\.0\.0\.1))(?::\d+)?(?:\/[A-Za-z0-9._-]+)*\/\d+$/;

const REQUIRED = ['EXPO_PUBLIC_API_URL', 'EXPO_PUBLIC_AUTH_URL'];

/** The URL's hostname, or null unless it is an http(s) URL with a host. */
function hostOf(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  return url.hostname || null;
}

/** The problems with the error reporting variables; none without a DSN. */
function reportingProblems(env, apiIsProd) {
  const dsn = env.EXPO_PUBLIC_SENTRY_DSN?.trim();
  if (!dsn) return [];
  const errors = [];
  // The value is not shown: a secret pasted into the wrong field would be.
  if (!DSN.test(dsn)) errors.push('EXPO_PUBLIC_SENTRY_DSN is not a Sentry DSN (https://<key>@<host>/<project>).');
  const environment = env.EXPO_PUBLIC_ENVIRONMENT?.trim() ?? '';
  if (!ENVIRONMENTS.includes(environment)) {
    errors.push(
      `EXPO_PUBLIC_ENVIRONMENT must be one of ${ENVIRONMENTS.join(', ')} when EXPO_PUBLIC_SENTRY_DSN is set; ` +
        `it is ${JSON.stringify(environment)}.`,
    );
  } else if ((environment === 'production') !== apiIsProd) {
    errors.push(
      `EXPO_PUBLIC_ENVIRONMENT and EXPO_PUBLIC_API_URL name different environments: "production" and a ` +
        `production api host (${PRODUCTION_API_HOSTS.join(', ')}) must be set together.\n` +
        `  EXPO_PUBLIC_ENVIRONMENT=${environment}\n` +
        `  EXPO_PUBLIC_API_URL=${env.EXPO_PUBLIC_API_URL.trim()}`,
    );
  }
  return errors;
}

/**
 * The problems with the two addresses: each must be set and an http(s) URL,
 * and both must be production or neither.
 *
 * @param {Record<string, string | undefined>} env
 * @param {{ showValues?: boolean }} [options] false keeps the values out of the messages
 * @returns {string[]}
 */
export function addressProblems(env, { showValues = true } = {}) {
  const errors = [];
  const values = {};
  for (const name of REQUIRED) {
    const value = env[name]?.trim();
    if (!value) {
      errors.push(
        `${name} is unset or empty. Set it as a build variable on the web service ` +
          `(it is baked into the bundle; the staging default is never used in an image).`,
      );
    } else if (hostOf(value) === null) {
      errors.push(`${name} is not an http(s) URL with a host${showValues ? `: ${JSON.stringify(value)}` : '.'}`);
    } else {
      values[name] = value;
    }
  }
  if (errors.length > 0) return errors;

  const api = values.EXPO_PUBLIC_API_URL;
  const auth = values.EXPO_PUBLIC_AUTH_URL;
  const apiIsProd = PRODUCTION_API_HOSTS.includes(hostOf(api));
  const authIsProd = hostOf(auth) === PRODUCTION_AUTH_HOST;
  if (apiIsProd !== authIsProd) {
    errors.push(
      `EXPO_PUBLIC_API_URL and EXPO_PUBLIC_AUTH_URL name different environments: ` +
        `a production api host (${PRODUCTION_API_HOSTS.join(', ')}) and ${PRODUCTION_AUTH_HOST} ` +
        `must be set together.` +
        (showValues ? `\n  EXPO_PUBLIC_API_URL=${api}\n  EXPO_PUBLIC_AUTH_URL=${auth}` : ''),
    );
  }
  return errors;
}

/**
 * Check the web build environment. Returns the list of problems; empty means
 * the build may proceed.
 *
 * @param {Record<string, string | undefined>} env
 * @returns {string[]}
 */
export function checkWebEnv(env) {
  const errors = addressProblems(env);
  // The reporting rules compare against the api host, so it must be readable.
  const apiHost = hostOf(env.EXPO_PUBLIC_API_URL?.trim());
  const authHost = hostOf(env.EXPO_PUBLIC_AUTH_URL?.trim());
  if (apiHost === null || authHost === null) return errors;
  return [...errors, ...reportingProblems(env, PRODUCTION_API_HOSTS.includes(apiHost))];
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const errors = checkWebEnv(process.env);
  if (errors.length > 0) {
    for (const error of errors) console.error(`check-web-env: ${error}`);
    process.exit(1);
  }
  console.log(
    `check-web-env: ok — EXPO_PUBLIC_API_URL=${process.env.EXPO_PUBLIC_API_URL.trim()} ` +
      `EXPO_PUBLIC_AUTH_URL=${process.env.EXPO_PUBLIC_AUTH_URL.trim()}`,
  );
}
