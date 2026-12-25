import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * Where the Sentry SDKs may be reached from (#468, #534). One file per platform
 * names its SDK, so no other code can start a client, or send anything, without
 * the scrub. They are two packages on two majors, and neither file names the
 * other's.
 *
 * The web's file is reached only through `import()`, so the SDK stays a file of
 * its own and the first screen does not wait for it (the inverse of
 * native-lazy-imports.test.ts). The phones' is reached only by a `require`
 * inside a function, in start.ts: at once, but never without a DSN.
 */
const ROOT = resolve(__dirname, '..');
const SHIPPED = ['app', 'components', 'constants', 'hooks', 'lib', 'src', 'vendor', 'index.ts'];
const CLIENTS = { 'lib/sentry/phone-client.ts': '@sentry/react-native', 'lib/sentry/web-client.ts': '@sentry/browser' };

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

/** The SDK packages a source names, without the path inside the package. */
const sdksIn = (source: string) => [...new Set([...source.matchAll(/['"](@sentry\/[a-z-]+)/g)].map(([, name]) => name))];
const loads = (source: string) => ({
  eager: /(?:from|^\s*import|require\()\s*['"][^'"]*web-client['"]/m.test(source),
  lazy: /import\(\s*['"][^'"]*web-client['"]\s*\)/.test(source),
});
/** Every mention of the phones' client but the type of its `require`. */
const phoneLoads = (source: string) =>
  [...source.matchAll(/(typeof import\(|import\(|require\(|from\s*|import\s*)['"][^'"]*phone-client['"]/g)]
    .map(([, how]) => how.trim())
    .filter((how) => how !== 'typeof import(');

describe('the Sentry SDKs', () => {
  it('are named in one file each, and the web one is only ever loaded lazily', () => {
    const files = shipped();
    expect(files.length).toBeGreaterThan(100);
    const named = files.map(({ file, source }) => [file, sdksIn(source)] as const).filter(([, sdks]) => sdks.length > 0);
    expect(Object.fromEntries(named)).toEqual(Object.fromEntries(Object.entries(CLIENTS).map(([file, sdk]) => [file, [sdk]])));
    expect(files.filter(({ source }) => loads(source).eager).map(({ file }) => file)).toEqual([]);
    expect(files.filter(({ source }) => loads(source).lazy).map(({ file }) => file)).toEqual([
      'lib/sentry/web-reporter.ts',
    ]);
  });

  it("the phones' is loaded in one place, by a require inside a function", () => {
    const found = shipped().flatMap(({ file, source }) => phoneLoads(source).map((how) => [file, how]));
    expect(found).toEqual([['lib/sentry/start.ts', 'require(']]);
    const start = shipped().find(({ file }) => file === 'lib/sentry/start.ts')?.source;
    expect(start).toContain("startPhoneReporting(phoneConfig(), () => require('./phone-client')");
  });

  it.each([
    ["import { x } from './phone-client';", ['from']],
    ["import './phone-client';", ['import']],
    ["load = () => import('./phone-client')", ['import(']],
    ["const c = require('./phone-client') as typeof import('./phone-client');", ['require(']],
    ["import { x } from './phone-reporter';", []],
  ])('the check of the phones reads %s', (line, how) => {
    expect(phoneLoads(line)).toEqual(how);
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
