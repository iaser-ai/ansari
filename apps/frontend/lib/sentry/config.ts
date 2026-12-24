import appJson from '@/app.json';

/**
 * Whether errors are reported, and under which labels (#468). Without a DSN
 * the app reports nothing. A DSN or environment that is wrong also means no
 * reporting: the web image refuses to build with one
 * (`scripts/check-web-env.mjs`), and a local export has no such guard.
 */
export const ENVIRONMENTS = ['development', 'staging', 'production'] as const;
export type Environment = (typeof ENVIRONMENTS)[number];

export interface ReportingConfig {
  dsn: string;
  environment: Environment;
  release: string;
}

/** `https://<key>@<host>/<project>`; plain http only to this machine. */
const DSN = /^(?:https:\/\/[A-Za-z0-9]+@[A-Za-z0-9.-]+|http:\/\/[A-Za-z0-9]+@(?:localhost|127\.0\.0\.1))(?::\d+)?(?:\/[A-Za-z0-9._-]+)*\/\d+$/;

export function isDsn(value: string): boolean {
  return DSN.test(value);
}

export function isEnvironment(value: string): value is Environment {
  return (ENVIRONMENTS as readonly string[]).includes(value);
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
  const dsn = env.dsn?.trim() ?? '';
  const environment = env.environment?.trim() ?? '';
  if (env.dev || !isDsn(dsn) || !isEnvironment(environment)) return null;
  return { dsn, environment, release: webRelease(appJson.expo.version, env.commit) };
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
