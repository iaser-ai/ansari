// The build's crash reporting values (#534), read for app.config.ts. Here and
// not there, so that they stay apart from the sign-in values, which have rules
// of their own.
const { ENVIRONMENTS, isDsn, isEnvironment } = require('../../lib/sentry/dsn.js');
const { sourcesHash } = require('../with-crash-reporting');

/** The Sentry project of this app. Not secrets; a self-hoster sets their own. */
const ORG = 'ansari-project-llc';
const PROJECT = 'ansari-app';

/**
 * The two config plugins, only with EXPO_PUBLIC_SENTRY_DSN_NATIVE: ours starts
 * the native SDK, and the SDK's own uploads what makes a report readable. A
 * wrong value fails the build and is not printed. Everything in these
 * properties is part of the fingerprint.
 *
 * The upload token is not read here: the upload tool takes SENTRY_AUTH_TOKEN
 * from the environment itself, so no config and no generated file holds it.
 *
 * @returns {[string, Record<string, unknown>][]}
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
    [
      '@sentry/react-native/expo',
      {
        organization: process.env.SENTRY_ORG?.trim() || ORG,
        project: process.env.SENTRY_PROJECT?.trim() || PROJECT,
        url: process.env.SENTRY_URL?.trim() || 'https://sentry.io/',
        // The mapping file and the native symbols, without native source files.
        experimental_android: { enableAndroidGradlePlugin: true, includeNativeSources: false },
      },
    ],
  ];
}

module.exports.crashReportingPlugins = crashReportingPlugins;
