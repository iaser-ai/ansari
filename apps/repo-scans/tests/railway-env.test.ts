// Scan 6 (owner directive 2026-11-12, #314, widened by #377): no code reads a
// RAILWAY_* variable. It walks every app and every package, so it lives here
// and runs uncached (issue #458) rather than in apps/api's cached test tasks.
import { describe, expect, it } from 'vitest';
import { railwayEnvHits, railwayScanDirs, railwayTreeHits, readSource, sourceFiles } from './scan';

// Outside any src/ or lib/: the operator scripts and config files apps/api and
// apps/auth run. A script reading RAILWAY_* breaks the rule just as well (codex).
const SCRIPTS_AND_CONFIG = [
  ...sourceFiles('apps/api/db'),
  ...sourceFiles('apps/api/scripts'),
  ...sourceFiles('apps/auth/scripts'),
  'apps/api/next.config.ts',
  'apps/api/drizzle.config.ts',
  'apps/api/sentry.server.config.ts',
  'apps/api/sentry.client.config.ts',
];

describe('scan 6: no code reads a RAILWAY_* variable (owner directive 2026-11-12, #314, #377)', () => {
  const SCAN_DIRS = railwayScanDirs();
  const FILES = [...new Set([...SCAN_DIRS.flatMap((dir) => sourceFiles(dir)), ...SCRIPTS_AND_CONFIG])];
  const tree = () => FILES.map((file) => ({ path: file, source: readSource(file) }));

  it('catches planted lines, whatever the access path', () => {
    for (const bad of [
      'const env = process.env.RAILWAY_ENVIRONMENT;',
      "const name = process.env['RAILWAY_ENVIRONMENT_NAME'];",
      'const sha = process.env[`RAILWAY_GIT_COMMIT_SHA`];',
      "const release = setting(env, 'RAILWAY_GIT_COMMIT_SHA');",
      'Sentry.init({ environment: process.env.RAILWAY_ENVIRONMENT || process.env.NODE_ENV });',
    ]) {
      expect(railwayEnvHits(bad), bad).not.toEqual([]);
    }
  });

  it('ignores near-misses', () => {
    for (const fine of [
      '// Railway injects RAILWAY_ENVIRONMENT; we read ENVIRONMENT instead',
      '/* RAILWAY_GIT_COMMIT_SHA is not read */ const x = 1;',
      "const host = 'postgres.railway.internal';",
      "const file = 'apps/api/railway.toml';",
      'const environment = process.env.ENVIRONMENT;',
      "const name = 'MY_RAILWAY';",
    ]) {
      expect(railwayEnvHits(fine), fine).toEqual([]);
    }
  });

  it('covers every app src/lib, every package, and the api and auth scripts', () => {
    for (const dir of ['apps/api/src', 'apps/api/lib', 'apps/auth/src', 'apps/frontend/src', 'apps/frontend/lib', 'apps/mcp/src', 'packages/auth', 'packages/types']) {
      expect(SCAN_DIRS, dir).toContain(dir);
    }
    for (const dir of ['apps/mcp', 'packages', 'apps/api/scripts', 'apps/auth/scripts', 'apps/api/db']) {
      expect(FILES.some((file) => file.startsWith(`${dir}/`)), dir).toBe(true);
    }
    expect(FILES).toContain('apps/api/next.config.ts');
    expect(FILES.length).toBeGreaterThan(200);
  });

  it('fails on a planted read in the tree, and passes once it is removed', () => {
    const planted = { path: 'apps/mcp/src/planted.ts', source: 'export const sha = process.env.RAILWAY_X;\n' };
    expect(railwayTreeHits([...tree(), planted])).toEqual({ 'apps/mcp/src/planted.ts': ['RAILWAY_X'] });
    expect(railwayTreeHits(tree())).toEqual({});
  });

  it('the tree has no hits, and no file is exempt', () => {
    const hits = railwayTreeHits(tree());
    const count = Object.values(hits).reduce((n, h) => n + h.length, 0);
    console.info(`[source-scan] RAILWAY_* reads (apps/*/src + apps/*/lib + packages/* + api/auth scripts): ${count} hits in ${FILES.length} files`);
    expect(hits).toEqual({});
  });
});
