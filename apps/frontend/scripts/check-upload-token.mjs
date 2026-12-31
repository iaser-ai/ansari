/**
 * First check of the web image (#468), in a build stage of its own:
 *
 *   node scripts/check-upload-token.mjs
 *
 * An image that reports errors (it has a Sentry DSN) must upload its source
 * maps, or every stack trace is unreadable. That needs the upload token. This
 * fails in seconds when it is missing, before the install. The value is never
 * printed.
 *
 * Plain Node, no dependencies: it runs before the install.
 */
import { fileURLToPath } from 'node:url';

/**
 * @param {Record<string, string | undefined>} env
 * @returns {string | null} the problem, or null
 */
export function uploadTokenProblem(env) {
  if (!env.EXPO_PUBLIC_SENTRY_DSN?.trim() || env.SENTRY_AUTH_TOKEN?.trim()) return null;
  return (
    'SENTRY_AUTH_TOKEN is unset or empty, and EXPO_PUBLIC_SENTRY_DSN is set. An image that reports errors ' +
    'must upload its source maps. Set the token on the web service, or remove the DSN.'
  );
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const problem = uploadTokenProblem(process.env);
  if (problem) {
    console.error(`check-upload-token: ${problem}`);
    process.exit(1);
  }
  console.log('check-upload-token: ok');
}
