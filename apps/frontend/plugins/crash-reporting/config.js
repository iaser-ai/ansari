// The build's crash reporting values (#534), read for app.config.ts. Here and
// not there, so that they stay apart from the sign-in values, which have rules
// of their own.
const { ENVIRONMENTS, isDsn, isEnvironment } = require('../../lib/sentry/dsn.js');
const { sourcesHash } = require('../with-crash-reporting');

/**
 * The two config plugins, only with EXPO_PUBLIC_SENTRY_DSN_NATIVE: ours starts
 * the native SDK, and the SDK's own uploads what makes a report readable. A
 * wrong value fails the build and is not printed. Everything in these
 * properties is part of the fingerprint.
 *
 * @returns {[string, Record<string, string>][]}
 */
function crashReportingPlugins() {
  const dsn = (process.env.EXPO_PUBLIC_SENTRY_DSN_NATIVE ?? '').trim();
  if (!dsn) return [];
  if (!isDsn(dsn)) throw new Error('EXPO_PUBLIC_SENTRY_DSN_NATIVE is not a Sentry DSN.');
  const environment = (process.env.EXPO_PUBLIC_ENVIRONMENT ?? '').trim();
  if (!isEnvironment(environment)) {
    throw new Error(
      `With EXPO_PUBLIC_SENTRY_DSN_NATIVE set, EXPO_PUBLIC_ENVIRONMENT must be one of: ${ENVIRONMENTS.join(', ')}.`,
    );
  }
  return [
    ['./plugins/with-crash-reporting', { dsn, environment, sources: sourcesHash() }],
    ['@sentry/react-native/expo', { organization: 'ansari-project-llc', project: 'ansari-app' }],
  ];
}

module.exports.crashReportingPlugins = crashReportingPlugins;
