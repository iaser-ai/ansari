// The removal scan of spec 441 (§8, scenario 24): the static leaderboard
// secret's variable is named by no code, configuration, env template or current
// document. It reads every file git tracks outside `legacy/` (the old
// projects: no check reads them, issue #462), so a builder's untracked scratch
// files are never read; historical records are excluded by path and the three
// legitimate mentions by an explicit allowance each.
//
// Like the other scans it is proven on planted lines before it is trusted on
// the tree, asserts a file floor so an empty walk cannot pass, and prints its
// counts for the review.
//
// It runs uncached (issue #458): its input is the whole tracked tree, which no
// list of turbo inputs can name, so this package's `test` task is `cache: false`
// and tests/task-config.test.ts pins that.
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  REMOVED_VARIABLE,
  REMOVED_VARIABLE_ALLOWED,
  REMOVED_VARIABLE_RECORD_DIRS,
  REMOVED_VARIABLE_UNSCANNED_DIRS,
  REPO_ROOT,
  removedVariableHits,
  removedVariableReads,
  trackedFiles,
} from './scan';

/** Every tracked regular file outside `legacy/`, with its text. Bytes are read as latin1: the name is ASCII, so no file type needs skipping. */
function readTracked(): { path: string; text: string }[] {
  return trackedFiles().filter(removedVariableReads).flatMap((file) => {
    const abs = path.join(REPO_ROOT, file);
    // A tracked path can be absent from the working tree (deleted, not yet committed) or a submodule directory.
    if (!existsSync(abs) || !statSync(abs).isFile()) return [];
    return [{ path: file, text: readFileSync(abs, 'latin1') }];
  });
}

const ENV_TEMPLATE = 'apps/api/.env.example';

describe(`scan 7: ${REMOVED_VARIABLE} is named nowhere current (#441)`, () => {
  const files = readTracked();

  it('walks the tracked tree, the places the variable lived included', () => {
    expect(files.length).toBeGreaterThan(1500);
    const paths = new Set(files.map((file) => file.path));
    for (const expected of [
      ENV_TEMPLATE,
      'apps/api/lib/config.ts',
      'apps/api/src/app/api/v1/chat/completions/route.ts',
      'turbo.json',
      'docs/self-hosting.md',
      'docs/cutover/service-keys-runbook.md',
      'codev/resources/arch.md',
      'RELEASE.md',
    ]) {
      expect(paths.has(expected), expected).toBe(true);
    }
  });

  it('catches the variable planted in the env template, and names the file', () => {
    const planted = files.map((file) =>
      file.path === ENV_TEMPLATE ? { ...file, text: `${file.text}\n${REMOVED_VARIABLE}=\n` } : file
    );
    expect(removedVariableHits(planted).hits).toEqual({ [ENV_TEMPLATE]: [`${REMOVED_VARIABLE}=`] });
  });

  it('catches every form of the name, a longer name that contains it included (by design)', () => {
    for (const bad of [
      `const key = process.env.${REMOVED_VARIABLE};`,
      `"globalEnv": ["${REMOVED_VARIABLE}"]`,
      `| \`${REMOVED_VARIABLE}\` | unset | the static secret |`,
      `# ${REMOVED_VARIABLE.toLowerCase()} is read by the harness`,
      // The near-miss of the plan: a different, longer name. It is a hit on purpose: any name
      // built on the removed one reads as the variable coming back.
      `${REMOVED_VARIABLE}S_NOTE=see the runbook`,
    ]) {
      expect(removedVariableHits([{ path: 'apps/api/x.ts', text: bad }]).hits, bad).toEqual({ 'apps/api/x.ts': [bad] });
    }
  });

  it('ignores the names that only resemble it', () => {
    for (const fine of [
      'export const API_KEY_INITIAL: KeyLimits = {',
      'export const API_VERIFY_KEY_ALERT = 200;',
      'a `leaderboard` API key, one per harness',
      "const API_API = '/api/v1/chat/completions';",
      'MCP_COMPLETE_KEY_MODE=log-only',
    ]) {
      expect(removedVariableHits([{ path: 'apps/api/x.ts', text: fine }]).hits, fine).toEqual({});
    }
  });

  it('excludes the historical records by path, and nothing beside them', () => {
    const line = `the route compares against ${REMOVED_VARIABLE}`;
    for (const dir of REMOVED_VARIABLE_RECORD_DIRS) {
      expect(removedVariableHits([{ path: `${dir}441-x.md`, text: line }]), dir).toMatchObject({ hits: {}, scanned: 0 });
    }
    for (const current of ['codev/resources/arch.md', 'codev/specs-notes.md', 'docs/codev/specs/x.md']) {
      expect(removedVariableHits([{ path: current, text: line }]).hits, current).toEqual({ [current]: [line] });
    }
  });

  it('leaves legacy/ out: a line that is a hit anywhere else is not reported there (#462)', () => {
    const line = `const key = process.env.${REMOVED_VARIABLE};`;
    expect(REMOVED_VARIABLE_UNSCANNED_DIRS).toEqual(['legacy/']);
    for (const path of ['legacy/whatsapp/src/config.py', 'legacy/frontend-web/src/app/_layout.tsx', 'legacy/x.ts']) {
      expect(removedVariableHits([{ path, text: line }]), path).toMatchObject({ hits: {}, scanned: 0 });
    }
    // Only the top-level directory: the same line under any other path is a hit.
    for (const path of ['apps/whatsapp/src/config.ts', 'apps/legacy/x.ts', 'legacy.ts', 'docs/legacy/x.md', 'legacy-notes/x.md']) {
      expect(removedVariableHits([{ path, text: line }]).hits, path).toEqual({ [path]: [line] });
    }
    // And the tree walk opens no file there, while git does track some.
    expect(trackedFiles().some((file) => file.startsWith('legacy/'))).toBe(true);
    expect(files.some((file) => file.path.startsWith('legacy/'))).toBe(false);
  });

  it('an allowance covers its file, or its one exact line, and nothing else', () => {
    const [release, configTest] = REMOVED_VARIABLE_ALLOWED;
    expect(release?.line).toBeDefined();
    const ownerStep = release?.line as string;
    // The exact line passes; the same line edited, or a second mention in the file, does not.
    expect(removedVariableHits([{ path: 'RELEASE.md', text: `intro\n${ownerStep}\noutro` }]).hits).toEqual({});
    // Under any step number: renumbering the release steps changes nothing. Any other prefix does not pass.
    for (const n of [1, 7, 12]) expect(removedVariableHits([{ path: 'RELEASE.md', text: `${n}. ${ownerStep}` }]).hits).toEqual({});
    for (const prefix of ['- ', 'Note: ', '7) ', ' 7. ']) {
      expect(removedVariableHits([{ path: 'RELEASE.md', text: `${prefix}${ownerStep}` }]).hits, prefix).toEqual({ 'RELEASE.md': [`${prefix}${ownerStep}`] });
    }
    const edited = ownerStep.replace('delete', 'keep');
    expect(removedVariableHits([{ path: 'RELEASE.md', text: edited }]).hits).toEqual({ 'RELEASE.md': [edited] });
    const second = `set ${REMOVED_VARIABLE} on backend`;
    expect(removedVariableHits([{ path: 'RELEASE.md', text: `${ownerStep}\n${second}` }]).hits).toEqual({ 'RELEASE.md': [second] });
    // The line is allowed in its own file only.
    expect(removedVariableHits([{ path: 'docs/self-hosting.md', text: ownerStep }]).hits).toEqual({ 'docs/self-hosting.md': [ownerStep] });
    // A whole-file allowance is by exact path.
    expect(configTest?.line).toBeUndefined();
    expect(removedVariableHits([{ path: 'apps/api/tests/config.test.ts', text: second }]).hits).toEqual({});
    expect(removedVariableHits([{ path: 'apps/api/tests/config.test.tsx', text: second }]).hits).not.toEqual({});
    expect(removedVariableHits([{ path: 'apps/auth/tests/config.test.ts', text: second }]).hits).not.toEqual({});
  });

  it('the tracked tree has no hits, and every allowance is still needed', () => {
    const { hits, used, scanned } = removedVariableHits(files);
    const count = Object.values(hits).reduce((n, lines) => n + lines.length, 0);
    console.info(
      `[source-scan] ${REMOVED_VARIABLE}: ${count} hits in ${scanned} current files ` +
        `(${files.length} tracked outside legacy/, ${files.length - scanned} historical records excluded, ${used.size} of ${REMOVED_VARIABLE_ALLOWED.length} allowances used)`
    );
    expect(hits).toEqual({});
    // 929 on 2026-12-02, after legacy/ (646 files) left the scan (#462).
    expect(scanned).toBeGreaterThan(850);
    expect([...used].sort()).toEqual(REMOVED_VARIABLE_ALLOWED.map((_, index) => index));
  });
});
