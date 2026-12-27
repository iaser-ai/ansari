/**
 * The rules for a DSN and an environment name. The app config and the build's
 * guards read them too, at build time and in plain Node. So this file is
 * JavaScript, imports nothing, and is CommonJS: a module here could be loaded
 * with `require` only by a Node that is new enough, and no build may depend on that.
 */
const ENVIRONMENTS = /** @type {const} */ (['development', 'staging', 'production']);
/** @typedef {(typeof ENVIRONMENTS)[number]} Environment */

/** `https://<key>@<host>/<project>`; plain http only to this machine. */
const DSN = /^(?:https:\/\/[A-Za-z0-9]+@([A-Za-z0-9.-]+)|http:\/\/[A-Za-z0-9]+@(?:localhost|127\.0\.0\.1))(?::(\d+))?(?:\/[A-Za-z0-9._-]+)*\/\d+$/;
/** One part of a host's name. */
const LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?!$)|$)){4}$/;

/** A name, or four numbers when the last part is a number: an address reads it so. */
function isHost(host) {
  const labels = host.split('.');
  return /^(?:\d+|0x[0-9a-f]*)$/i.test(labels[labels.length - 1]) ? IPV4.test(host) : host.length <= 253 && labels.every((label) => LABEL.test(label));
}

/**
 * Not with `URL`: this runs in the app too, where that is not a full one.
 *
 * @param {string} value
 */
function isDsn(value) {
  const parts = DSN.exec(value);
  if (!parts) return false;
  const [, host, port] = parts;
  return (host === undefined || isHost(host)) && (port === undefined || (Number(port) >= 1 && Number(port) <= 65535));
}

/**
 * Which project a DSN is of: `<host>/<project>`, without the key.
 *
 * @param {string} value a DSN
 */
function dsnProject(value) {
  return value.slice(value.indexOf('@') + 1).toLowerCase();
}

/**
 * @param {string} value
 * @returns {value is Environment}
 */
function isEnvironment(value) {
  return ENVIRONMENTS.some((one) => one === value);
}

module.exports.ENVIRONMENTS = ENVIRONMENTS;
module.exports.isDsn = isDsn;
module.exports.dsnProject = dsnProject;
module.exports.isEnvironment = isEnvironment;
