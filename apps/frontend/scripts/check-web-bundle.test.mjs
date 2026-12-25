import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, it } from 'vitest';

import { readBundle } from './check-web-bundle.mjs';

const PNPM = '/node_modules/.pnpm/x@1.0.0/node_modules';
const SDK = `${PNPM}/@sentry/browser/build/npm/esm/prod/client.js`;
const bundleProblem = (from) => readBundle(from).problem;
let dist;

function write(name, map) {
  const dir = join(dist, '_expo/static/js/web');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), '');
  if (map) writeFileSync(join(dir, `${name}.map`), JSON.stringify(map));
}

beforeEach(() => {
  dist = mkdtempSync(join(tmpdir(), 'check-web-bundle-'));
});
afterEach(() => rmSync(dist, { recursive: true, force: true }));

it("passes the SDK's own files, also those named after what is left out", () => {
  write('index.js', { sources: ['/apps/frontend/index.ts'] });
  write('client.js', {
    sources: [SDK, `${PNPM}/@sentry/browser-utils/build/esm/web-vitals/inp.js`, `${PNPM}/@sentry/core/build/esm/feedback.js`],
  });
  expect(bundleProblem(dist)).toBeNull();
});

it.each(['@sentry/replay/build/a.js', '@sentry/replay-canvas/build/a.js', '@sentry/feedback/build/a.js', 'web-vitals/dist/a.js'])(
  'fails on %s, in either form of a map',
  (file) => {
    write('client.js', { sources: [SDK, `${PNPM}/${file}`] });
    expect(bundleProblem(dist)).toContain(file);
    write('client.js', { sections: [{ map: { sources: [SDK] } }, { map: { sources: [`${PNPM}/${file}`] } }] });
    expect(bundleProblem(dist)).toContain(file);
  },
);

it('fails when it cannot see', () => {
  write('client.js', { sources: ['/other.js'] });
  expect(bundleProblem(dist)).toContain('nothing was checked');
  write('client.js', { sources: [SDK] });
  write('index.js', { sources: [] });
  expect(bundleProblem(dist)).toContain('index.js names no file');
  rmSync(join(dist, '_expo/static/js/web/index.js.map'));
  expect(bundleProblem(dist)).toContain('no source map for index.js');
  for (const name of ['index.js', 'client.js']) rmSync(join(dist, '_expo/static/js/web', name));
  expect(bundleProblem(dist)).toContain('no script');
  rmSync(join(dist, '_expo'), { recursive: true });
  expect(() => bundleProblem(dist)).toThrow();
});
