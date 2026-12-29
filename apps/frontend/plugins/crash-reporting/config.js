// The build's crash reporting values (#534), read for app.config.ts. Here and
// not there, so that they stay apart from the sign-in values, which have rules
// of their own.
const { ENVIRONMENTS, isDsn, isEnvironment } = require('../../lib/sentry/dsn.js');
const { requireOwnDsn, sentryProject } = require('./sentry-project.js');

/**
 * What the SDK on Android reads from the manifest alone; the options that
 * JavaScript gives it have no name for these. By the names of sentry-android
 * 8.57.0: one that it does not know does nothing, so look again at an upgrade.
 */
const ANDROID_OFF = [
  // No start of its own: JavaScript starts it, after the old app's files are gone.
  'auto-init',
  // The contexts of the last launch, written to disk.
  'enable-scope-persistence',
  // The list of the app's libraries.
  'send-modules',
  'enable-root-check',
  'anr.enable',
  'memory-limiter.enable',
  // On by default, and enableMetrics in JavaScript does not reach it.
  'metrics.enabled',
  'breadcrumbs.user-interaction',
  'traces.frames-tracking',
].map((name) => `io.sentry.${name}`);

/**
 * The two config plugins, only with EXPO_PUBLIC_SENTRY_DSN_NATIVE: ours turns
 * parts of the native SDK off, and the SDK's own uploads what makes a report
 * readable. A wrong DSN or environment, or a DSN of another project, fails the build
 * and is not printed. They are not given to the plugins: JavaScript holds them, and everything in these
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
  const own = {
    SENTRY_ORG: process.env.SENTRY_ORG,
    SENTRY_PROJECT: process.env.SENTRY_PROJECT,
    SENTRY_URL: process.env.SENTRY_URL,
    SENTRY_DSN_PROJECT: process.env.SENTRY_DSN_PROJECT,
  };
  const { organization, project, url } = sentryProject(own);
  requireOwnDsn(dsn, own);
  return [
    ['./plugins/with-crash-reporting', { off: ANDROID_OFF }],
    [
      '@sentry/react-native/expo',
      {
        organization,
        project,
        url,
        // The mapping file and the native symbols, without native source files.
        experimental_android: { enableAndroidGradlePlugin: true, includeNativeSources: false },
      },
    ],
  ];
}

module.exports.ANDROID_OFF = ANDROID_OFF;
module.exports.crashReportingPlugins = crashReportingPlugins;
