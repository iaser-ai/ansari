import { execFile } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';

const ROOT = resolve(__dirname, '..', '..');
const run = promisify(execFile);

/** The app config, and every file that it reads. */
const CONFIG_FILES = ['app.json', 'app.config.ts', 'package.json', 'lib/sentry/dsn.js'];
/**
 * What the app config reads from the environment, blank. A developer's own
 * values must not reach a test.
 */
export const BLANK_ENV = {
  EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID: '',
  EXPO_PUBLIC_APPLE_SIGN_IN: '',
  EXPO_PUBLIC_SENTRY_DSN_NATIVE: '',
  EXPO_PUBLIC_ENVIRONMENT: '',
  SENTRY_ORG: '',
  SENTRY_PROJECT: '',
  SENTRY_URL: '',
  SENTRY_DSN_PROJECT: '',
};

/** A throwaway project with this one's config and packages. */
export function copyProject(): { project: string; remove: () => void } {
  const project = mkdtempSync(join(tmpdir(), 'ansari-prebuild-'));
  for (const file of CONFIG_FILES) {
    mkdirSync(dirname(join(project, file)), { recursive: true });
    copyFileSync(join(ROOT, file), join(project, file));
  }
  cpSync(join(ROOT, 'plugins'), join(project, 'plugins'), { recursive: true });
  for (const folder of ['node_modules', 'assets']) symlinkSync(join(ROOT, folder), join(project, folder), 'dir');
  return { project, remove: () => rmSync(project, { recursive: true, force: true }) };
}

/** A real prebuild of `platform` in such a project: afresh, or `again` over the folder that is there. */
export async function prebuild(
  project: string,
  platform: 'ios' | 'android',
  env: Record<string, string> = {},
  { again = false } = {},
) {
  await run('npx', ['expo', 'prebuild', '--no-install', '--platform', platform, ...(again ? ['--no-clean'] : [])], {
    cwd: project,
    env: { ...process.env, ...BLANK_ENV, ...env, EXPO_NO_TELEMETRY: '1', CI: '1' },
    maxBuffer: 32 * 1024 * 1024,
  });
}
