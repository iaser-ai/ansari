/**
 * The rules for a DSN and an environment name. The app config reads them too,
 * at build time and in plain Node. So this file is JavaScript, which every
 * Node that Expo supports can load, and it imports nothing.
 */
export const ENVIRONMENTS = /** @type {const} */ (['development', 'staging', 'production']);
/** @typedef {(typeof ENVIRONMENTS)[number]} Environment */

/** `https://<key>@<host>/<project>`; plain http only to this machine. */
const DSN = /^(?:https:\/\/[A-Za-z0-9]+@[A-Za-z0-9.-]+|http:\/\/[A-Za-z0-9]+@(?:localhost|127\.0\.0\.1))(?::\d+)?(?:\/[A-Za-z0-9._-]+)*\/\d+$/;

/** @param {string} value */
export function isDsn(value) {
  return DSN.test(value);
}

/**
 * @param {string} value
 * @returns {value is Environment}
 */
export function isEnvironment(value) {
  return ENVIRONMENTS.some((one) => one === value);
}
