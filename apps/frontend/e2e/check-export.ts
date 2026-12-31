import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { API, AUTH, EXPORT_DIR } from './addresses.mjs';

const REMEDY = 'Run `pnpm --filter ansari-frontend test:e2e`, which makes it.';

/** Refuses an export that is not there, or was built to call anything but the mock. */
export function checkExport(dir: string): void {
  if (!existsSync(path.join(dir, 'index.html'))) {
    throw new Error(`No web export in ${path.basename(dir)}/. ${REMEDY}`);
  }
  const scripts = readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.js'))
    .map((file) => readFileSync(path.join(dir, file), 'utf8'));
  for (const address of [API, AUTH]) {
    if (!scripts.some((source) => source.includes(address))) {
      throw new Error(`The web export in ${path.basename(dir)}/ was not built to call ${address}. ${REMEDY}`);
    }
  }
}

export default function globalSetup(): void {
  checkExport(path.resolve(__dirname, '..', EXPORT_DIR));
}
