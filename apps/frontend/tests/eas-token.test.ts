import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { REFUSED } from '../scripts/check-phone-env.mjs';

/**
 * Who can start a job that sees the upload token (#534), and that nothing
 * quietly turns an upload off. The token is a secret variable of the EAS
 * environments, so every EAS build and update job has it.
 */
const ROOT = resolve(__dirname, '..');
const REPO = resolve(ROOT, '..', '..');
const GITHUB = join(REPO, '.github', 'workflows');
const EAS = join(ROOT, '.eas', 'workflows');

/** A YAML file without its comments. No value in these files has a `#`. */
const withoutComments = (source: string) =>
  source
    .split('\n')
    .map((line) => line.replace(/(^|\s)#.*$/, ''))
    .join('\n');

/** The names of what starts a workflow, in either way of writing them. */
export function triggers(source: string): string[] {
  const text = withoutComments(source);
  const inline = /^['"]?on['"]?:[ \t]*(\S.*)$/m.exec(text)?.[1];
  if (inline) return inline.replace(/[[\]{}'"\s]/g, '').split(',').map((one) => one.split(':')[0]);
  const block = /^['"]?on['"]?:[ \t]*\n((?:[ \t]+.*\n|[ \t]*\n)*)/m.exec(`${text}\n`)?.[1] ?? '';
  const indent = /^[ \t]+/.exec(block.replace(/^\s*\n/, ''))?.[0] ?? '  ';
  return block
    .split('\n')
    .filter((line) => line.startsWith(indent) && /\S/.test(line[indent.length] ?? ''))
    .map((line) => line.trim().replace(/^- /, '').split(':')[0]);
}

const files = (folder: string) => readdirSync(folder).filter((name) => /\.ya?ml$/.test(name));
const read = (folder: string, name: string) => readFileSync(join(folder, name), 'utf8');

describe('who can start a job that sees the upload token', () => {
  it('an EAS workflow starts by hand only: not on a push or a pull request', () => {
    expect(Object.fromEntries(files(EAS).map((name) => [name, triggers(read(EAS, name))]))).toEqual({
      'build.yml': ['workflow_dispatch'],
      'update.yml': ['workflow_dispatch'],
    });
  });

  it('a GitHub workflow that can start one also starts by hand only', () => {
    const starting = files(GITHUB).filter((name) => /EXPO_TOKEN|\beas\b/.test(withoutComments(read(GITHUB, name))));
    expect(Object.fromEntries(starting.map((name) => [name, triggers(read(GITHUB, name))]))).toEqual({
      'eas-build.yml': ['workflow_dispatch'],
      'eas-update.yml': ['workflow_dispatch'],
    });
    // Not vacuous: the reader sees the triggers of a workflow that has others.
    expect(triggers(read(GITHUB, 'ci.yml'))).toContain('pull_request');
  });

  it.each([
    ['on: push', ['push']],
    ['on: [push, pull_request]', ['push', 'pull_request']],
    ['on:\n  workflow_dispatch:\n    inputs:\n      a:\n  pull_request_target:\njobs:\n  x:', ['workflow_dispatch', 'pull_request_target']],
    ['on:\n  # push:\n  workflow_dispatch:\n', ['workflow_dispatch']],
    ['on:\n  - push\n  - schedule\n', ['push', 'schedule']],
    ['"on":\n  schedule:\n    - cron: x\n', ['schedule']],
    ['name: x\njobs:\n  a:', []],
  ])('the triggers of %j are read', (source, found) => {
    expect(triggers(source)).toEqual(found);
  });
});

describe('the uploads', () => {
  it('the update job uploads its source maps, and the one for no crash reporting does not', () => {
    expect(withoutComments(read(EAS, 'update.yml')).match(/^ {6}upload_sentry_sourcemaps: (.*)$/gm)).toEqual([
      '      upload_sentry_sourcemaps: true',
      '      upload_sentry_sourcemaps: false',
    ]);
  });

  /** The files of this app and of the workflows, but not the checks and the prose about them. */
  const shipped = execFileSync('git', ['ls-files', '-co', '--exclude-standard', 'apps/frontend', '.github'], { cwd: REPO, encoding: 'utf8' })
    .split('\n')
    .filter((file) => /\.(?:[cm]?[jt]sx?|json|ya?ml|sh|swift|kt|toml|web|env\S*)$|\.env/.test(file) && !/\.test\.|\/tests\/|\/scripts\/check-/.test(file));
  const naming = (pattern: RegExp, sources = shipped.map((file) => [file, readFileSync(join(REPO, file), 'utf8')])) =>
    sources.filter(([, source]) => pattern.test(source)).map(([file]) => file);
  /** Each would let a build pass without what makes its reports readable, or change what is uploaded. */
  const OFF = new RegExp(`\\b(?:${Object.keys(REFUSED).join('|')}|disableAutoUpload)\\b(?!=true, )`);

  it('nothing allows one to fail or turns one off', () => {
    expect(shipped).toContain('apps/frontend/eas.json');
    expect(shipped).toContain('apps/frontend/.eas/workflows/update.yml');
    expect(shipped).toContain('.github/workflows/eas-build.yml');
    expect(shipped).toContain('apps/frontend/plugins/with-crash-reporting.js');
    expect(naming(OFF)).toEqual([]);
    for (const name of Object.keys(REFUSED)) expect(naming(OFF, [['a', `${name}: 1`]])).toEqual(['a']);
    expect(naming(OFF, [['a', 'SENTRY_ALLOW_FAILURE: true'], ['b', 'export SENTRY_DISABLE_AUTO_UPLOAD=true\n'], ['c', 'SENTRY_ALLOW']])).toEqual(['a', 'b']);
  });

  it("the token's name is in no file that is in the app, and never with Expo's public prefix", () => {
    const inApp = shipped.filter((file) => /^apps\/frontend\/(?:app|components|constants|hooks|lib|src|vendor|locales|index\.ts|app\.json|app\.config\.ts|eas\.json)\b/.test(file));
    expect(inApp.length).toBeGreaterThan(100);
    const sources = inApp.map((file) => [file, readFileSync(join(REPO, file), 'utf8')]);
    expect(naming(/SENTRY_AUTH_TOKEN/, sources)).toEqual([]);
    expect(naming(/EXPO_PUBLIC_\w*(?:AUTH_)?TOKEN/)).toEqual([]);
    // Not vacuous: the web image's build names it.
    expect(naming(/SENTRY_AUTH_TOKEN/)).toContain('apps/frontend/scripts/web-source-maps.mjs');
  });
});
