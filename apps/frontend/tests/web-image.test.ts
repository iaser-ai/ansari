import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * The web image's build arguments (#466) and stages (#468). Only declared ARGs
 * reach the build, and only in the stage that declares them.
 *
 * It never takes the two iOS-only variables: app.config.ts fails any export
 * given the Google iOS client id without EXPO_PUBLIC_APPLE_SIGN_IN=true
 * (Guideline 4.8), so a web service that also held the iOS values would
 * otherwise fail its build.
 *
 * And it keeps the source-map upload token away from the install and the
 * export, where any package's script could read it.
 */
const dockerfile = readFileSync(join(resolve(__dirname, '..'), 'Dockerfile.web'), 'utf8');

const TOKEN = 'SENTRY_AUTH_TOKEN';
const DSN = 'EXPO_PUBLIC_SENTRY_DSN';

interface Stage {
  name: string;
  from: string;
  /** Instructions after FROM, comments removed and continued lines joined. */
  lines: string[];
}

function stagesOf(text: string): Stage[] {
  const lines = text
    .split('\n')
    .filter((line) => !/^\s*#/.test(line))
    .join('\n')
    .replace(/\\\n/g, ' ')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const stages: Stage[] = [{ name: '(before the first stage)', from: '', lines: [] }];
  for (const line of lines) {
    const from = /^FROM\s+(?:--\S+\s+)*(\S+)(?:\s+AS\s+(\S+))?/i.exec(line);
    if (from) stages.push({ name: from[2] ?? '(served)', from: from[1] ?? '', lines: [] });
    else stages.at(-1)?.lines.push(line);
  }
  return stages.filter(({ from, lines: own }) => from || own.length > 0);
}

/** The names a stage declares with ARG, in order; one line may declare several. */
const args = (stage: Stage) =>
  stage.lines
    .filter((line) => /^ARG\s/i.test(line))
    .flatMap((line) => line.split(/\s+/).slice(1).map((one) => one.split('=')[0] ?? ''));

/** What is wrong with how the stages handle the token, the maps and the DSN. */
function problems(text: string): string[] {
  const stages = stagesOf(text);
  const found: string[] = [];
  const names = stages.map(({ name }) => name).join(' ');
  if (names !== 'token-check builder maps (served)') found.push(`stages: ${names}`);
  const stage = (name: string) => stages.find((one) => one.name === name) ?? { name, from: '', lines: [] };
  const at = (one: Stage, pattern: RegExp) => one.lines.findIndex((line) => pattern.test(line));

  const withToken = stages.filter((one) => args(one).includes(TOKEN)).map(({ name }) => name);
  if (withToken.join(' ') !== 'token-check maps') found.push(`token declared in: ${withToken.join(' ')}`);
  if (stages.some(({ lines }) => lines.some((line) => /^ENV\s/i.test(line) && line.includes(TOKEN)))) {
    found.push('token in an ENV');
  }
  for (const name of ['token-check', 'builder', 'maps']) {
    if (!args(stage(name)).includes(DSN)) found.push(`no DSN in ${name}`);
  }

  const builder = stage('builder');
  const install = at(builder, /^RUN pnpm install\b/);
  const refusal = at(builder, /^RUN if \[ -n "\$SENTRY_AUTH_TOKEN" \]; then .*exit 1; fi$/);
  if (install < 0) found.push('no install in builder');
  if (refusal < 0 || refusal > install) found.push('no refusal before the install');
  if (at(builder, /^COPY --from=token-check\s/) < 0) found.push('the token check is unused, so it is skipped');
  for (const name of ['EXPO_PUBLIC_RELEASE', 'RAILWAY_GIT_COMMIT_SHA']) {
    if (at(builder, new RegExp(`^ARG ${name}$`)) < install) found.push(`${name} is not below the install`);
  }
  const exported = at(builder, /run build:web --source-maps external$/);
  if (exported < 0 || at(builder, /web-source-maps\.mjs prepare /) < exported) found.push('maps not prepared');

  const maps = stage('maps');
  if (maps.from !== 'builder' || at(maps, /web-source-maps\.mjs upload /) < 0) found.push('maps not uploaded');
  const served = stage('(served)').lines.filter((line) => /^COPY --from=/i.test(line));
  if (served.length !== 1 || !served[0]?.startsWith('COPY --from=maps ')) found.push('served files not from maps');
  return found;
}

describe('Dockerfile.web', () => {
  it('declares exactly these variables', () => {
    expect(Object.fromEntries(stagesOf(dockerfile).map((stage) => [stage.name, args(stage)]))).toEqual({
      'token-check': [DSN, TOKEN],
      builder: [
        'EXPO_PUBLIC_API_URL',
        'EXPO_PUBLIC_AUTH_URL',
        'EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID',
        'EXPO_PUBLIC_APPLE_SERVICES_ID',
        DSN,
        'EXPO_PUBLIC_ENVIRONMENT',
        'EXPO_PUBLIC_RELEASE',
        'RAILWAY_GIT_COMMIT_SHA',
      ],
      maps: [DSN, TOKEN, 'SENTRY_ORG', 'SENTRY_PROJECT', 'SENTRY_URL'],
      '(served)': [],
    });
  });

  it('keeps the token from the install and the export, and serves no map', () => {
    expect(problems(dockerfile)).toEqual([]);
  });

  /** One changed line each; the replacement must change something. */
  const planted: [string, string | RegExp, string, string][] = [
    ['the token in builder', 'WORKDIR /repo', `WORKDIR /repo\nARG ${TOKEN}`, 'token declared in: token-check builder maps'],
    ['the token beside another ARG', 'ARG EXPO_PUBLIC_API_URL', `ARG EXPO_PUBLIC_API_URL ${TOKEN}=x`, 'token declared in'],
    ['the token before the first stage', /^/, `ARG ${TOKEN}\n`, 'token declared in'],
    ['the token in an ENV', 'ENV EXPO_NO_TELEMETRY=1', `ENV A=1 \\\n  ${TOKEN}=$${TOKEN}`, 'token in an ENV'],
    ['maps without the DSN', `AS maps\nARG ${DSN}`, 'AS maps', 'no DSN in maps'],
    ['no refusal', /RUN if \[ -n .*\n/, '', 'no refusal before the install'],
    ['a refusal that is a comment', 'RUN if [', '# RUN if [', 'no refusal before the install'],
    ['an unused check stage', /COPY --from=token-check .*\n/, '', 'the token check is unused'],
    ['the release above the install', 'WORKDIR /repo', 'WORKDIR /repo\nARG EXPO_PUBLIC_RELEASE', 'EXPO_PUBLIC_RELEASE is not below'],
    ['the commit above the install', 'WORKDIR /repo', 'WORKDIR /repo\nARG RAILWAY_GIT_COMMIT_SHA', 'RAILWAY_GIT_COMMIT_SHA is not below'],
    ['an export without maps', ' --source-maps external', '', 'maps not prepared'],
    ['files served from builder', 'COPY --from=maps', 'COPY --from=builder', 'served files not from maps'],
  ];
  it.each(planted)('the check finds %s', (_label, from, to, expected) => {
    const changed = dockerfile.replace(from, () => to);
    expect(changed).not.toBe(dockerfile);
    expect(problems(changed).join('\n')).toContain(expected);
  });

  /** Runs the image's own export line with a stand-in `pnpm` that prints the release it was given. */
  function exportedRelease(args: Record<string, string>): string {
    const line = stagesOf(dockerfile).find(({ name }) => name === 'builder')?.lines.find((one) => /run build:web /.test(one));
    const bin = mkdtempSync(join(tmpdir(), 'web-image-'));
    try {
      writeFileSync(join(bin, 'pnpm'), '#!/bin/sh\nprintf "[%s]" "$EXPO_PUBLIC_RELEASE"\n');
      chmodSync(join(bin, 'pnpm'), 0o755);
      const env = { PATH: `${bin}${delimiter}${process.env.PATH ?? ''}`, ...args } as unknown as NodeJS.ProcessEnv;
      return execFileSync('/bin/sh', ['-c', (line ?? '').replace(/^RUN /, '')], { encoding: 'utf8', env });
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  }

  // The export line is the Linux image's own shell line, so there is nothing to run it with on Windows (CONTRIBUTING.md).
  it.skipIf(process.platform === 'win32')("names the release after Railway's commit, unless one is set (#548)", () => {
    expect(exportedRelease({ RAILWAY_GIT_COMMIT_SHA: 'abcdef0' })).toBe('[abcdef0]');
    expect(exportedRelease({ RAILWAY_GIT_COMMIT_SHA: 'abcdef0', EXPO_PUBLIC_RELEASE: '' })).toBe('[abcdef0]');
    expect(exportedRelease({ RAILWAY_GIT_COMMIT_SHA: 'abcdef0', EXPO_PUBLIC_RELEASE: '1234567' })).toBe('[1234567]');
    expect(exportedRelease({})).toBe('[]');
  });

  it('the check reads ARG lines only: a comment naming a variable is not one', () => {
    expect(stagesOf(`FROM x AS y\n# ARG ${TOKEN}\nARG EXPO_PUBLIC_X`).map(args)).toEqual([['EXPO_PUBLIC_X']]);
  });
});

describe('Caddyfile', () => {
  const caddyfile = readFileSync(join(resolve(__dirname, '..'), 'Caddyfile'), 'utf8');

  it('keeps shared conversations out of search results (#319), and nothing else of the app', () => {
    const noindex = [...caddyfile.matchAll(/^\theader (.*X-Robots-Tag.*)$/gm)].map((m) => m[1]);
    expect(noindex).toEqual(['/share/* X-Robots-Tag "noindex"']);
  });
});
