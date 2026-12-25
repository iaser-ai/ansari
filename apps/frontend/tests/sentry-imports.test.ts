import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * Where the Sentry SDK may be reached from (#468). One file names it, so no
 * other code can start a client, or send anything, without the scrub; and that
 * file is reached only through `import()`, so the SDK stays a file of its own
 * and the first screen does not wait for it. The inverse of
 * native-lazy-imports.test.ts.
 */
const ROOT = resolve(__dirname, '..');
const SHIPPED = ['app', 'components', 'constants', 'hooks', 'lib', 'src', 'vendor', 'index.ts'];
const CLIENT = 'lib/sentry/web-client.ts';

function shipped(): { file: string; source: string }[] {
  const out: { file: string; source: string }[] = [];
  const walk = (path: string) => {
    if (statSync(path).isDirectory()) {
      for (const entry of readdirSync(path)) if (entry !== 'node_modules') walk(join(path, entry));
    } else if (/\.(ts|tsx|js|jsx)$/.test(path) && !/\.test\.(ts|tsx|js|jsx)$/.test(path)) {
      out.push({ file: relative(ROOT, path), source: readFileSync(path, 'utf8') });
    }
  };
  for (const entry of SHIPPED) walk(join(ROOT, entry));
  return out;
}

const namesSdk = (source: string) => /['"]@sentry\//.test(source);
const loads = (source: string) => ({
  eager: /(?:from|^\s*import|require\()\s*['"][^'"]*web-client['"]/m.test(source),
  lazy: /import\(\s*['"][^'"]*web-client['"]\s*\)/.test(source),
});

describe('the Sentry SDK', () => {
  it('is named in one file, and that file is only ever loaded lazily', () => {
    const files = shipped();
    expect(files.length).toBeGreaterThan(100);
    expect(files.filter(({ source }) => namesSdk(source)).map(({ file }) => file)).toEqual([CLIENT]);
    expect(files.filter(({ source }) => loads(source).eager).map(({ file }) => file)).toEqual([]);
    expect(files.filter(({ source }) => loads(source).lazy).map(({ file }) => file)).toEqual([
      'lib/sentry/web-reporter.ts',
    ]);
  });

  it.each([
    ["import { x } from './web-client';", true, false],
    ["import './web-client';", true, false],
    ["export * from '@/lib/sentry/web-client';", true, false],
    ["const c = require('./web-client');", true, false],
    ["load = () => import('./web-client')", false, true],
    ["import { x } from './web-reporter';", false, false],
  ])('the check reads %s', (line, eager, lazy) => {
    expect(loads(line)).toEqual({ eager, lazy });
  });
});
