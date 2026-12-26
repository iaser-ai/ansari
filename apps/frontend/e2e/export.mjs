/**
 * Exports the web app for the end-to-end suite: the `expo export` of `build:web`,
 * with the suite's own addresses baked in. The web image's differs in one flag: it
 * adds `--source-maps external`, which writes maps beside the same bundle.
 *
 * It builds the environment itself, because a shell assignment can set a variable
 * but not remove one. A developer's own ids, error reporting or addresses must not
 * reach this export: they would add buttons, load outside scripts, or send requests
 * to a live service.
 */
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { API, AUTH, EXPORT_DIR } from './addresses.mjs';

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const env = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !/^(EXPO_PUBLIC_|SENTRY_)/.test(name)),
);

rmSync(path.join(app, EXPORT_DIR), { recursive: true, force: true });

const { status, error } = spawnSync(
  process.execPath,
  [createRequire(import.meta.url).resolve('expo/bin/cli'), 'export', '--platform', 'web', '--output-dir', EXPORT_DIR],
  {
    cwd: app,
    stdio: 'inherit',
    env: {
      ...env,
      EXPO_PUBLIC_API_URL: API,
      EXPO_PUBLIC_AUTH_URL: AUTH,
      EXPO_NO_DOTENV: '1',
      EXPO_NO_TELEMETRY: '1',
      CI: '1',
    },
  },
);
if (error) throw error;
process.exit(status ?? 1);
