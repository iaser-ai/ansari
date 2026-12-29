// Scan 11 (#610): the lockfile holds none of the versions whose advisories a newer
// version already fixed. Most of them come back quietly: a dependency still declares
// a range that admits them, and only an entry under `overrides:` in
// pnpm-workspace.yaml keeps them out.
//
// Proven on planted versions and near misses before it is trusted on the tree, and
// prints what it found.
import { describe, expect, it } from 'vitest';
import { LOCKFILE, requiredText, VULNERABLE, vulnerableVersions } from './scan';

const lockfile = (...keys: string[]) => `packages:\n${keys.map((key) => `  '${key}':\n    resolution: {integrity: x}\n`).join('')}`;
const found = (...keys: string[]) => vulnerableVersions(lockfile(...keys)).vulnerable;

describe('scan 11: no version with a known, fixed advisory comes back (#610)', () => {
  it('finds every version the lockfile held before the fix', () => {
    const before = ['undici@7.29.1', 'ws@8.21.0', 'node-forge@1.4.5', 'es-toolkit@1.50.0', 'hono@4.13.16'];
    expect(found(...before)).toHaveLength(before.length);
  });

  it('passes the first fixed version and finds the first vulnerable one, for every package', () => {
    for (const { name, from, fixed } of VULNERABLE) {
      expect(found(`${name}@${fixed}`), name).toEqual([]);
      expect(found(`${name}@${from}`), name).toHaveLength(1);
    }
  });

  it('finds the versions that close the first alerts but have advisories of their own', () => {
    const halfway = ['undici@7.30.2', 'ws@8.23.1', 'node-forge@1.5.0', 'hono@4.13.26'];
    expect(found(...halfway)).toHaveLength(halfway.length);
  });

  it('finds a vulnerable version on a neighbouring release line', () => {
    // undici 8.13.1 is what the newest wrangler pinned when this was written.
    expect(found('undici@8.13.1')).toEqual(['undici@8.13.1 (fixed in 8.14.1)']);
    expect(found('ws@7.5.15')).toEqual(['ws@7.5.15 (fixed in 7.5.16)']);
  });

  it('compares numbers, not text, and finds a bad copy beside a good one', () => {
    expect(found('hono@4.13.9')).toHaveLength(1);
    expect(found('hono@4.13.100', 'ws@8.100.0')).toEqual([]);
    expect(found('ws@8.23.4', 'ws@8.21.0')).toEqual(['ws@8.21.0 (fixed in 8.23.4)']);
  });

  it('leaves alone the patched versions of older lines, and packages with a similar name', () => {
    expect(found('undici@6.29.2', 'ws@7.5.16', '@hono/node-server@2.1.11', '@expo/ws-tunnel@2.0.1', 'undici-types@5.26.5')).toEqual([]);
  });

  it('fails on a version it cannot read, instead of passing it', () => {
    expect(() => found('hono@latest')).toThrow('not a version');
  });

  it('the tree holds none', () => {
    const { packages, held, vulnerable } = vulnerableVersions(requiredText(LOCKFILE));
    console.info(`[source-scan] vulnerable versions: ${packages} packages locked, ${vulnerable.length} vulnerable; looked at ${held.join(', ')}`);
    // An empty or unreadable list of packages must not pass.
    expect(packages).toBeGreaterThan(1000);
    expect(held.length).toBeGreaterThan(0);
    expect(vulnerable).toEqual([]);
  });
});
