// Scan 10 (#608): the end-to-end job runs in the image Playwright publishes, with
// the browsers inside. An image of another version has other browsers, and the
// workflow that uses it runs only on some pull requests; this check runs on all.
//
// Proven on planted changes and near misses before it is trusted on the tree, and
// prints what it compared.
import { describe, expect, it } from 'vitest';
import { E2E_WORKFLOW, LOCKFILE, playwrightImageProblems, requiredText } from './scan';

const workflow = (container: string, run = 'pnpm exec turbo run test:e2e') =>
  `jobs:\n  frontend-e2e:\n    runs-on: ubuntu-latest\n${container}    steps:\n      - uses: actions/checkout@v7\n      - run: ${run}\n`;
const image = (ref: string) => `    container:\n      image: ${ref}\n`;
const lockfile = (version: string) =>
  `importers:\n  apps/frontend:\n    devDependencies:\n      '@playwright/test':\n        specifier: ${version}\n        version: ${version}\n`;

const good = workflow(image('mcr.microsoft.com/playwright:v2.3.4-resolute'));
const problems = (workflowText: string, lockfileText = lockfile('2.3.4')) => playwrightImageProblems(workflowText, lockfileText).problems;

describe("scan 10: the end-to-end job's image is the installed Playwright's (#608)", () => {
  it('passes when the versions are the same, in either way of writing the image', () => {
    expect(problems(good)).toEqual([]);
    expect(problems(workflow('    container: mcr.microsoft.com/playwright:v2.3.4-noble\n'))).toEqual([]);
    expect(problems(good, lockfile('2.3.4(react@19.0.0)'))).toEqual([]);
  });

  it('fails when either moves without the other, and says what to change', () => {
    expect(problems(good, lockfile('2.3.5'))).toEqual([
      "the end-to-end job's image is Playwright 2.3.4, but the lockfile installs @playwright/test 2.3.5: " +
        'set the image in .github/workflows/frontend-e2e.yml to v2.3.5',
    ]);
    expect(problems(good.replace('v2.3.4', 'v2.3.40'))).toHaveLength(1);
  });

  it("fails on an image that is not Playwright's, or carries no exact version", () => {
    for (const ref of [
      'node:22',
      'mcr.microsoft.com/playwright:latest',
      'mcr.microsoft.com/playwright:v2.3-resolute',
      'mcr.microsoft.com/playwright/python:v2.3.4-resolute',
      // Docker goes by the digest and ignores the tag.
      `mcr.microsoft.com/playwright:v2.3.4-resolute@sha256:${'0'.repeat(64)}`,
    ]) {
      expect(problems(workflow(image(ref))), ref).toHaveLength(1);
    }
  });

  it('fails when the job, its image or the installed version is not there', () => {
    expect(problems(workflow(''))).toEqual(['the end-to-end job runs in no container image']);
    expect(problems('jobs: {}\n')).toHaveLength(1);
    expect(problems(good, 'importers: {}\n')).toHaveLength(1);
  });

  it('fails when the job fetches browsers or system packages itself', () => {
    for (const run of [
      'pnpm --filter ansari-frontend exec playwright install --with-deps chromium webkit',
      'pnpm dlx playwright@2.3.4 install-deps chromium',
      'sudo apt-get install -y libwebkit',
    ]) {
      expect(problems(good.replace('pnpm exec turbo run test:e2e', run)), run).toHaveLength(1);
    }
    expect(problems(good.replace('pnpm exec turbo run test:e2e', 'pnpm install --frozen-lockfile'))).toEqual([]);
  });

  it('the tree agrees', () => {
    const found = playwrightImageProblems(requiredText(E2E_WORKFLOW), requiredText(LOCKFILE));
    console.info(`[source-scan] playwright: image ${found.image}, installed ${found.installed}`);
    expect(found.problems).toEqual([]);
  });
});
