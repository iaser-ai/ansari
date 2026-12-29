import appJson from '@/app.json';
import { isDsn, isEnvironment, type Environment } from './dsn';

export { ENVIRONMENTS, isDsn, isEnvironment, type Environment } from './dsn';

/**
 * Whether errors are reported, and under which labels (#468). Without a DSN
 * the app reports nothing. A DSN or environment that is wrong also means no
 * reporting: the web image refuses to build with one
 * (`scripts/check-web-env.mjs`), and a local export has no such guard.
 */
export interface ReportingConfig {
  dsn: string;
  environment: Environment;
  release: string;
}

/** `ansari-web@4.0.0+0123456789ab`, or without the commit when it is not one. */
export function webRelease(version: string, commit: string | undefined): string {
  const sha = commit?.trim() ?? '';
  return /^[0-9a-f]{7,40}$/i.test(sha) ? `ansari-web@${version}+${sha.slice(0, 12)}` : `ansari-web@${version}`;
}

export function resolveConfig(env: {
  dsn: string | undefined;
  environment: string | undefined;
  commit: string | undefined;
  dev: boolean;
}): ReportingConfig | null {
  const phone = resolvePhoneConfig(env);
  return phone && { ...phone, release: webRelease(appJson.expo.version, env.commit) };
}

/** The same without a release: on a phone it is the native build's own. */
export type PhoneConfig = Omit<ReportingConfig, 'release'>;

/**
 * The switch that turns reporting off on the phones, native crashes included:
 * set to false and published as an update, it reaches the builds that are out.
 * It is not part of the fingerprint; taking the DSN away would change that.
 */
const PHONES_REPORT = true;

export function resolvePhoneConfig(env: {
  dsn: string | undefined;
  environment: string | undefined;
  dev: boolean;
}): PhoneConfig | null {
  const dsn = env.dsn?.trim() ?? '';
  const environment = env.environment?.trim() ?? '';
  return env.dev || !isDsn(dsn) || !isEnvironment(environment) ? null : { dsn, environment };
}

/** The configuration of this bundle; the values are inlined when it is built. */
export function reportingConfig(): ReportingConfig | null {
  return resolveConfig({
    dsn: process.env.EXPO_PUBLIC_SENTRY_DSN,
    environment: process.env.EXPO_PUBLIC_ENVIRONMENT,
    commit: process.env.EXPO_PUBLIC_RELEASE,
    dev: __DEV__,
  });
}

/**
 * The configuration of a phone bundle (#534). The DSN has a name of its own:
 * the legacy app is built from the same EAS environments, reads
 * EXPO_PUBLIC_SENTRY_DSN there, and reports to another project.
 *
 * `readUpdates` gives what `expo-updates` says of the build, and is called only
 * with a good configuration. A development build can run a published update, which
 * is no development bundle. Its launcher then takes the build's channel away, so
 * no channel means off as well: a build that is to report needs one, as every
 * build from EAS has. Where `expo-updates` is turned off by configuration or could
 * not start (a full disk) there is none either, and the build runs its own
 * bundle: that one reports.
 */
export function phoneConfig(readUpdates: () => { channel: string | null; isEnabled: boolean }, on = PHONES_REPORT): PhoneConfig | null {
  if (!on) return null;
  const config = resolvePhoneConfig({
    dsn: process.env.EXPO_PUBLIC_SENTRY_DSN_NATIVE,
    environment: process.env.EXPO_PUBLIC_ENVIRONMENT,
    dev: __DEV__,
  });
  if (!config) return null;
  const { channel, isEnabled } = readUpdates();
  return channel === 'development' || (isEnabled && !channel) ? null : config;
}
