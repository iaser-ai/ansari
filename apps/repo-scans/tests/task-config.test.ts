// Pins for issue #458. The scans in this package read trees no input list can
// name, so they are only honest while turbo never replays them, and apps/api's
// cached test tasks are only cheap while they do not hash the whole repository
// on the scans' behalf.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPO_ROOT } from './scan';

/** A turbo.json parsed. It is JSONC: `//` comments are dropped, but not a `//` or a glob inside a string. */
function parseTurbo(source: string): { tasks: Record<string, { cache?: boolean; inputs?: string[] }> } {
  return JSON.parse(source.replace(/"(?:[^"\\]|\\.)*"|\/\/[^\n]*/g, (match) => (match.startsWith('"') ? match : '')));
}

const read = (rel: string) => parseTurbo(readFileSync(path.join(REPO_ROOT, rel), 'utf8'));

/** The repo-root inputs that take in a whole app, every app, or the whole tree. */
function treeWideInputs(inputs: readonly string[]): string[] {
  return inputs.filter((input) => /^\$TURBO_ROOT\$\/(\*\*|apps\/\*\/(\*\*|src\/|lib\/)|apps\/\*\*|packages\/\*\*|codev\/|legacy\/\*\/(src|\*$))/.test(input));
}

describe('turbo task configuration of the repo-wide scans (#458)', () => {
  it('reads JSONC, keeping globs and slashes inside strings', () => {
    const parsed = parseTurbo('{\n  // why\n  "tasks": { "test": { "cache": false, "inputs": ["$TURBO_ROOT$/apps/*/src/**", "a//b"] } } // end\n}');
    expect(parsed.tasks.test).toEqual({ cache: false, inputs: ['$TURBO_ROOT$/apps/*/src/**', 'a//b'] });
  });

  it("this package's test task is never cached", () => {
    expect(read('apps/repo-scans/turbo.json').tasks.test?.cache).toBe(false);
    // The root task it extends is cached: without the override here a warm cache would replay the scans.
    expect(read('turbo.json').tasks.test?.cache).toBeUndefined();
  });

  it('recognises a tree-wide input, and not a named file or one directory', () => {
    const wide = ['$TURBO_ROOT$/**', '$TURBO_ROOT$/apps/*/src/**', '$TURBO_ROOT$/apps/*/lib/**', '$TURBO_ROOT$/apps/*/**', '$TURBO_ROOT$/packages/**', '$TURBO_ROOT$/codev/resources/**', '$TURBO_ROOT$/legacy/*/src/**', '$TURBO_ROOT$/legacy/*/*'];
    expect(treeWideInputs(wide)).toEqual(wide);
    expect(
      treeWideInputs(['$TURBO_DEFAULT$', '.env.ci', '$TURBO_ROOT$/apps/auth/src/**', '$TURBO_ROOT$/packages/auth/drizzle/**', '$TURBO_ROOT$/apps/*/railway.toml', '$TURBO_ROOT$/legacy/*/railway.toml', '$TURBO_ROOT$/docs/**', '$TURBO_ROOT$/RELEASE.md'])
    ).toEqual([]);
  });

  it("apps/api's test tasks hash no tree-wide input: a scan that needs one belongs in this package", () => {
    const { tasks } = read('apps/api/turbo.json');
    for (const task of ['test', 'test:coverage']) {
      const inputs = tasks[task]?.inputs;
      expect(inputs, task).toBeDefined();
      expect((inputs as string[]).length, task).toBeGreaterThan(10);
      expect(treeWideInputs(inputs as string[]), task).toEqual([]);
    }
  });
});
