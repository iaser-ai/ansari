// The one Sentry project that a build reports and uploads to (#534). What of a
// native crash is stored, rules in that project decide, so a DSN of any other
// project fails the build. The host and the number in project.json were READ from
// the public JavaScript of the staging web app. Until check-sentry-project.mjs has
// passed on the real project they are a reading, not a fact, and no build may be
// made with a DSN (RELEASE.md). Read by the config plugins, check-phone-env.mjs and
// check-sentry-project.mjs, the first two before anything is installed.
const { dsnProject, isDsn } = require('../../lib/sentry/dsn.js');
const COMMITTED = require('./project.json');

/** A self-hoster's own project. All four, so that one left in an environment cannot send the upload token somewhere else. */
const OWN = ['SENTRY_ORG', 'SENTRY_PROJECT', 'SENTRY_URL', 'SENTRY_DSN_PROJECT'];

/** Where the upload token may be sent: https, or this machine. */
function isAddress(value) {
  try {
    const { protocol, hostname, username, password, search, hash } = new URL(value);
    return (protocol === 'https:' || (protocol === 'http:' && hostname === '127.0.0.1')) && !(username || password || search || hash);
  } catch {
    return false;
  }
}

/**
 * The committed project, or the one that `env` names. No error shows a value.
 *
 * @param {Record<string, string | undefined>} env
 * @returns {{ organization: string, project: string, url: string, dsnProject: string, id: string }}
 */
function sentryProject(env) {
  const [organization, project, url, target] = OWN.map((name) => env[name]?.trim() ?? '');
  const missing = OWN.filter((name) => !env[name]?.trim());
  if (missing.length === OWN.length) {
    return { organization: COMMITTED.organization, project: COMMITTED.project, url: COMMITTED.url, dsnProject: `${COMMITTED.ingest}/${COMMITTED.id}`, id: COMMITTED.id };
  }
  if (missing.length > 0) {
    throw new Error(`SENTRY_ORG, SENTRY_PROJECT, SENTRY_URL and SENTRY_DSN_PROJECT go together: set all four for a Sentry project of your own, or none. Not set: ${missing.join(', ')}.`);
  }
  if (!isAddress(url)) throw new Error('SENTRY_URL must be an address that begins with https://: the upload token is sent there.');
  if (!isDsn(`https://key@${target}`)) throw new Error('SENTRY_DSN_PROJECT must be the part of the DSN after the @: <host>/<project number>.');
  return { organization, project, url, dsnProject: target.toLowerCase(), id: target.split('/').at(-1) };
}

/** Throws when a well-formed DSN is of another project than `sentryProject(env)`. */
function requireOwnDsn(dsn, env) {
  if (dsnProject(dsn) !== sentryProject(env).dsnProject) {
    throw new Error('EXPO_PUBLIC_SENTRY_DSN_NATIVE is of another Sentry project than plugins/crash-reporting/project.json names (your own: SENTRY_DSN_PROJECT). Only that project is known to delete what a native crash must not keep.');
  }
}

module.exports.sentryProject = sentryProject;
module.exports.requireOwnDsn = requireOwnDsn;
