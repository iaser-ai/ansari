import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The stored session, and the device's guest, are written in one place (#535):
 * `session-storage.ts` knows whose session may be written over. `store.ts` has
 * the functions themselves. And no step of its queue makes a request: it holds
 * the tabs' lock. That last scan reads these two files only: what `context.tsx`
 * hands to a step is not seen by it, and must keep to the same rule.
 */
const ROOT = path.join(__dirname, '..');
const sources = ['app', 'components', 'hooks', 'lib', 'constants'].flatMap((folder) =>
  readdirSync(path.join(ROOT, folder), { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
    .map((file) => path.join(folder, file)),
);
const code = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const read = (file: string) => code(readFileSync(path.join(ROOT, file), 'utf8'));

const WRITES = /\b(loadSession|saveSession|clearSession|saveGuestCredentials|clearGuestCredentials)\b/;
const REQUESTS = /\b(authApi|apiFetch|customFetch|fetch)\b/;
const HOME = ['store.ts', 'session-storage.ts'].map((file) => path.join('lib', 'auth', file));

describe('who writes the stored session', () => {
  it('one file, over the store, and nobody else', () => {
    expect(sources.length).toBeGreaterThan(150);
    expect(sources.filter((file) => WRITES.test(read(file))).sort()).toEqual([...HOME].sort());
  });

  it('it makes no request', () => {
    for (const file of HOME) expect(read(file)).not.toMatch(REQUESTS);
  });

  it('the scans can fail (planted lines, and near misses they leave alone)', () => {
    expect(WRITES.test(code('await saveSession(next);'))).toBe(true);
    expect(WRITES.test(code("import { clearGuestCredentials } from '@/lib/auth/store';"))).toBe(true);
    expect(WRITES.test(code('// saveSession(next)\nreadStoredSession(); loadGuestCredentials();'))).toBe(false);
    expect(REQUESTS.test(code('await authApi.signIn(email, password)'))).toBe(true);
    expect(REQUESTS.test(code('prefetching();\n  // fetch(url)'))).toBe(false);
  });
});
