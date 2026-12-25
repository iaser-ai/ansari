/**
 * The rules for a DSN and an environment name. app.config.ts reads them too,
 * at build time and in plain Node, so this file imports nothing.
 */
export const ENVIRONMENTS = ['development', 'staging', 'production'] as const;
export type Environment = (typeof ENVIRONMENTS)[number];

/** `https://<key>@<host>/<project>`; plain http only to this machine. */
const DSN = /^(?:https:\/\/[A-Za-z0-9]+@[A-Za-z0-9.-]+|http:\/\/[A-Za-z0-9]+@(?:localhost|127\.0\.0\.1))(?::\d+)?(?:\/[A-Za-z0-9._-]+)*\/\d+$/;

export function isDsn(value: string): boolean {
  return DSN.test(value);
}

export function isEnvironment(value: string): value is Environment {
  return (ENVIRONMENTS as readonly string[]).includes(value);
}
