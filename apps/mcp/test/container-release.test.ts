import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {delimiter, join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {DEFAULT_RELEASE} from '../src/server/operation-log.js';
import {releaseFromEnv} from '../src/server/runtime-config.js';

const dockerfile = readFileSync(fileURLToPath(new URL('../Dockerfile', import.meta.url)), 'utf8');

/** Runs the image's own start command with a stand-in `node`, and reads the release the server would report. */
function startedRelease(variables: Record<string, string>): string {
  const [command, ...args] = JSON.parse(/^CMD (\[.*\])$/m.exec(dockerfile)![1]!) as string[];
  const bin = mkdtempSync(join(tmpdir(), 'ansari-mcp-start-'));
  try {
    writeFileSync(join(bin, 'node'), '#!/bin/sh\nprintf "%s|%s" "$*" "$ANSARI_RELEASE"\n');
    chmodSync(join(bin, 'node'), 0o755);
    const path = `${bin}${delimiter}${process.env.PATH ?? ''}`;
    const [started, release] = execFileSync('/usr/bin/env', [command!, ...args], {encoding: 'utf8', env: {PATH: path, ...variables}}).split('|');
    assert.equal(started, 'dist/server/index.js');
    return releaseFromEnv({ANSARI_RELEASE: release});
  } finally {
    rmSync(bin, {recursive: true, force: true});
  }
}

// Railway leaves a dashboard reference to its commit empty, so the image maps the commit itself (#548).
// The start command is the Linux image's own shell line, so there is nothing to run it with on Windows (CONTRIBUTING.md).
const skip = process.platform === 'win32' && 'runs a POSIX shell command';
test('the container reports the commit Railway gives it, unless a release is set', {skip}, () => {
  assert.equal(startedRelease({RAILWAY_GIT_COMMIT_SHA: 'abcdef0'}), 'abcdef0');
  assert.equal(startedRelease({RAILWAY_GIT_COMMIT_SHA: 'abcdef0', ANSARI_RELEASE: ''}), 'abcdef0');
  assert.equal(startedRelease({RAILWAY_GIT_COMMIT_SHA: 'abcdef0', ANSARI_RELEASE: 'v1.2.3'}), 'v1.2.3');
  assert.equal(startedRelease({}), DEFAULT_RELEASE);
});
