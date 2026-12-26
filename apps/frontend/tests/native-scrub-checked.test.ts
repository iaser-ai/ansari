import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import names from '../lib/sentry/names.json';
import checked from '../plugins/crash-reporting/checked.json';
import { checkedNow, writeKotlin, writeSwift } from '../plugins/with-crash-reporting';

/**
 * CI can neither compile Swift nor run the Kotlin (#534, P5). It holds instead
 * that nothing changed since scripts/check-native-scrub.mjs last saw the three
 * scrubs agree; that script alone writes the record.
 */
const ROOT = resolve(__dirname, '..');
const folder = mkdtempSync(join(tmpdir(), 'ansari-scrub-checked-'));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const FILES = [
  'plugins/crash-reporting/CrashReporting.swift',
  'plugins/crash-reporting/EventScrub.swift',
  'plugins/crash-reporting/CrashReporting.kt',
  'plugins/crash-reporting/EventScrub.kt',
  'lib/sentry/names.json',
  'tests/fixtures/scrub-cases.json',
];

describe('the record of the last comparison', () => {
  it('is of these files and this SDK. If not: run "node scripts/check-native-scrub.mjs" on a Mac and commit its record', () => {
    expect(checkedNow()).toEqual(checked);
  });

  it('covers the four native files, the names and the cases', () => {
    expect(Object.keys(checked.files).sort()).toEqual([...FILES].sort());
  });

  describe('a change', () => {
    const copy = join(folder, 'app');
    const sdk = 'node_modules/@sentry/react-native/package.json';
    for (const file of [...FILES, sdk]) {
      mkdirSync(dirname(join(copy, file)), { recursive: true });
      cpSync(join(ROOT, file), join(copy, file), { dereference: true });
    }
    cpSync(join(ROOT, 'plugins'), join(copy, 'plugins'), { recursive: true });
    symlinkSync(join(ROOT, 'node_modules', 'expo'), join(copy, 'node_modules', 'expo'), 'dir');
    const now = (createRequire(join(copy, 'package.json'))('./plugins/with-crash-reporting.js') as { checkedNow: typeof checkedNow }).checkedNow;

    /** What differs from the record after `change` of `file`, which is undone. */
    const after = (file: string, change: (source: string) => string) => {
      const path = join(copy, file);
      const source = readFileSync(path, 'utf8');
      writeFileSync(path, change(source));
      try {
        const { sdk: version, files } = now();
        const differing = Object.entries(files).filter(([name, hash]) => (checked.files as Record<string, string>)[name] !== hash);
        return [...(version === checked.sdk ? [] : ['sdk']), ...differing.map(([name]) => name)];
      } finally {
        writeFileSync(path, source);
      }
    };

    it('the copy itself is as recorded', () => {
      expect(after(FILES[0], (source) => source)).toEqual([]);
    });

    it.each(FILES)('of one character in %s is seen', (file) => {
      expect(after(file, (source) => `${source} `)).toEqual([file]);
    });

    it('of the version of the SDK is seen', () => {
      expect(after(sdk, (source) => source.replace(/"version": "[^"]+"/, '"version": "8.28.99"'))).toEqual(['sdk']);
    });
  });
});

describe('the list of names in the generated files (P4b)', () => {
  const values = { DSN: 'https://0@example.com/1', ENVIRONMENT: 'staging', PACKAGE: 'chat.ansari.app' };
  const every = names.flatMap((group) => group.names);

  it.each([
    ['EventScrub.swift', writeSwift, /let names: Set<String> = \[\n([\s\S]*?)\n {2}\]/, (text: string) => text],
    ['EventScrub.kt', writeKotlin, /val NAMES: Set<String> = setOf\(\n([\s\S]*?)\n {2}\)/, (text: string) => text.replaceAll('\\$', '$')],
  ] as const)('%s has names.json, and nothing else', (file, write, list, unescape) => {
    write(folder, values);
    const source = readFileSync(join(folder, file), 'utf8');
    const lines = list.exec(source)?.[1].split('\n') ?? [];
    const found = lines.map((line) => /^ {4}"(.+)",$/.exec(line)?.[1] ?? line);
    // A bare dollar sign would start a template in Kotlin.
    if (file.endsWith('.kt')) expect(found.filter((name) => /(?<!\\)\$/.test(name))).toEqual([]);
    expect(found.map(unescape)).toEqual(every);
    expect(every).toContain('WindowManager$BadTokenException');
    expect(source).not.toMatch(/__[A-Z]+__/);
  });
});
