// Scan 6 (owner directive 2026-11-12, #314, widened by #377 and #548): no code
// reads a RAILWAY_* variable; the Dockerfiles that map the commit are the one
// exception. It walks every app and every package, so it lives here and runs
// uncached (issue #458) rather than in apps/api's cached test tasks.
import { statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  RAILWAY_DEPLOYMENT_FILES,
  RAILWAY_GIT_REFERENCE,
  REMOVED_VARIABLE_RECORD_DIRS,
  REPO_ROOT,
  railwayDockerfileNames,
  railwayEnvHits,
  railwayScanFiles,
  railwayTreeHits,
  readSource,
  trackedFiles,
} from './scan';

describe('scan 6: no code reads a RAILWAY_* variable (owner directive 2026-11-12, #314, #377, #548)', () => {
  const FILES = railwayScanFiles();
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

  it('covers the code of every app and package, and every Dockerfile', () => {
    for (const dir of [
      'apps/api/src', 'apps/api/lib', 'apps/api/db', 'apps/api/scripts', 'apps/auth/src', 'apps/auth/scripts', 'apps/eval',
      'apps/frontend/app', 'apps/frontend/components', 'apps/frontend/hooks', 'apps/frontend/lib', 'apps/frontend/scripts',
      'apps/mcp/src', 'apps/mcp/scripts', 'apps/whatsapp/src', 'packages/auth', 'packages/types',
    ]) {
      expect(FILES.some((file) => file.startsWith(`${dir}/`)), dir).toBe(true);
    }
    for (const file of [
      'apps/api/next.config.ts', 'apps/api/sentry.server.config.ts', 'apps/frontend/app.config.ts', 'apps/frontend/metro.config.js',
      'apps/api/Dockerfile', 'apps/auth/Dockerfile', 'apps/whatsapp/Dockerfile', ...Object.keys(RAILWAY_DEPLOYMENT_FILES),
    ]) {
      expect(FILES, file).toContain(file);
    }
    expect(FILES.length).toBeGreaterThan(200);
  });

  it('reads a Dockerfile by its instructions, not its comments', () => {
    expect(railwayDockerfileNames('# RAILWAY_ENVIRONMENT is not read\nARG RAILWAY_X\nRUN echo $RAILWAY_X')).toEqual(['RAILWAY_X']);
  });

  it('fails on a planted read: in code, in another Dockerfile, or of another name in an exempt one', () => {
    const planted = [
      { path: 'apps/mcp/src/planted.ts', source: 'export const sha = process.env.RAILWAY_GIT_COMMIT_SHA;\n', names: ['RAILWAY_GIT_COMMIT_SHA'] },
      { path: 'apps/api/Dockerfile', source: 'ARG RAILWAY_GIT_COMMIT_SHA\n', names: ['RAILWAY_GIT_COMMIT_SHA'] },
      { path: 'apps/mcp/Dockerfile', source: 'ARG RAILWAY_GIT_COMMIT_SHA RAILWAY_ENVIRONMENT\n', names: ['RAILWAY_GIT_COMMIT_SHA', 'RAILWAY_ENVIRONMENT'] },
    ];
    for (const { names, ...file } of planted) {
      expect(railwayTreeHits([...tree().filter((one) => one.path !== file.path), file]), file.path).toEqual({ ...RAILWAY_DEPLOYMENT_FILES, [file.path]: names });
    }
  });

  it('the tree has exactly the stated deployment files, and no code', () => {
    const hits = railwayTreeHits(tree());
    console.info(`[source-scan] RAILWAY_* names in apps/ and packages/: ${Object.keys(hits).length} files (all deployment files) of ${FILES.length}`);
    expect(hits).toEqual(RAILWAY_DEPLOYMENT_FILES);
  });

  it('no current file prescribes a dashboard reference to the commit, which Railway leaves empty (#548)', () => {
    const open = '$' + '{{';
    for (const bad of [`${open}RAILWAY_GIT_COMMIT_SHA}}`, `${open} RAILWAY_GIT_BRANCH }}`, `${open}mcp.RAILWAY_GIT_COMMIT_SHA}}`]) expect(bad).toMatch(RAILWAY_GIT_REFERENCE);
    for (const fine of ['${RAILWAY_GIT_COMMIT_SHA}', `${open}backend.RAILWAY_PUBLIC_DOMAIN}}`]) expect(fine).not.toMatch(RAILWAY_GIT_REFERENCE);

    // Every tracked file, whatever its type. Records of past work (codev/) keep what was true when written, and no check reads legacy/.
    const outside = ['legacy/', ...REMOVED_VARIABLE_RECORD_DIRS];
    const files = trackedFiles().filter((file) => !outside.some((dir) => file.startsWith(dir)) && statSync(path.join(REPO_ROOT, file), { throwIfNoEntry: false })?.isFile());
    for (const file of ['RELEASE.md', 'apps/mcp/README.md', 'apps/mcp/.env.example', 'apps/frontend/railway.toml', 'docs/self-hosting.md']) expect(files).toContain(file);
    expect(files.filter((file) => RAILWAY_GIT_REFERENCE.test(readSource(file)))).toEqual([]);
  });
});
