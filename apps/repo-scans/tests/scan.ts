// The repo-wide scans (issue #458): rules over trees too wide for any one
// package's task hash. Scans 1 to 5 stay in apps/api/tests/source-scan/; the
// numbers here continue theirs.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { parse } from 'yaml';

export const REPO_ROOT = path.resolve(__dirname, '../../..');

const SOURCE_FILE = /\.(ts|tsx|js|mjs|cjs)$/;

export function readSource(rel: string): string {
  return readFileSync(path.join(REPO_ROOT, rel), 'utf8');
}

/** The code with every comment removed: identifiers, literals and punctuation only. */
export function codeWithoutComments(source: string): string {
  const parsed = ts.createSourceFile('scan.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  return ts.createPrinter({ removeComments: true }).printFile(parsed);
}

/** Historical records, excluded by path: rewriting them would falsify the record (spec 441 §8). */
export const RECORD_DIRS = ['codev/specs/', 'codev/plans/', 'codev/reviews/', 'codev/state/', 'codev/projects/'] as const;

/**
 * Out of the scans altogether: the old projects under `legacy/` (owner,
 * 2026-12-02; issue #462: no check reads them). They are not opened.
 */
export const UNSCANNED_DIRS = ['legacy/'] as const;

/** Whether the scans of the whole tree read this tracked path at all. */
export const isScanned = (file: string): boolean => !UNSCANNED_DIRS.some((dir) => file.startsWith(dir));

/** Every file git tracks, repo-relative with `/` separators. Throws when git cannot answer. */
export function trackedFiles(): string[] {
  const result = spawnSync('git', ['ls-files', '-z'], { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`git ls-files failed: ${result.error?.message ?? result.stderr}`);
  return result.stdout.split('\0').filter((file) => file.length > 0);
}

/** Every tracked regular file outside `legacy/`, with its text. Bytes are read as latin1: the names searched for are ASCII, so no file type needs skipping. */
export function readTracked(): { path: string; text: string }[] {
  return trackedFiles().filter(isScanned).flatMap((file) => {
    const abs = path.join(REPO_ROOT, file);
    // A tracked path can be absent from the working tree (deleted, not yet committed) or a submodule directory.
    if (!existsSync(abs) || !statSync(abs).isFile()) return [];
    return [{ path: file, text: readFileSync(abs, 'latin1') }];
  });
}

// ── Scan 6: no code reads a RAILWAY_* variable (owner directive 2026-11-12) ──

/**
 * Our code reads only our own names (owner, 2026-11-12, via main, #314). Any
 * `RAILWAY_*` name in code counts, whatever the access path (`process.env.X`,
 * `process.env['X']`, or a helper taking the name as a string, as apps/mcp's
 * `setting(env, 'X')` does); comments do not, since docs explaining the rule
 * name the variables. Deployment files are the exception (owner, 2026-12-25,
 * #548): RAILWAY_ALLOWED_FILES.
 */
const RAILWAY_NAME = /\bRAILWAY_[A-Z0-9_]+\b/g;

/** Each RAILWAY_* name the code (comments removed) mentions, in order. */
export function railwayEnvHits(source: string): string[] {
  return codeWithoutComments(source).match(RAILWAY_NAME) ?? [];
}

/**
 * The only files that may name the platform's variables, and exactly the ones
 * each names. The two Dockerfiles map the commit to our own name, because
 * Railway resolves a dashboard reference to it as an empty string; the
 * container check sets it, standing in for Railway (#548).
 */
export const RAILWAY_ALLOWED_FILES: Readonly<Record<string, readonly string[]>> = {
  'apps/frontend/Dockerfile.web': ['RAILWAY_GIT_COMMIT_SHA'],
  'apps/mcp/Dockerfile': ['RAILWAY_GIT_COMMIT_SHA'],
  'apps/mcp/scripts/verify-container.sh': ['RAILWAY_GIT_COMMIT_SHA'],
};

/** Files whose comments start with `#`: Dockerfiles and shell scripts. */
const SHELL_FILE = /(^|\/)Dockerfile[^/]*$|\.sh$/;
const APP_TEST = /^apps\/(?:[^/]+\/tests?\/|.*\.test\.[a-z]+$)/;

/**
 * What scan 6 reads (#377, #548): every tracked source file, shell script and
 * Dockerfile under `apps/` and `packages/`, so a new app or directory joins
 * without an edit here. An app's tests are left out: they name the variables to
 * prove that nothing reads them.
 */
export function railwayScanFiles(): string[] {
  return trackedFiles().filter(
    (file) => /^(apps|packages)\//.test(file) && (SOURCE_FILE.test(file) || SHELL_FILE.test(file)) && !APP_TEST.test(file) && existsSync(path.join(REPO_ROOT, file)),
  );
}

/** The distinct RAILWAY_* names a Dockerfile or shell script mentions; its comment lines do not count. */
export function railwayShellNames(source: string): string[] {
  return [...new Set(source.replace(/^\s*#.*$/gm, '').match(RAILWAY_NAME) ?? [])];
}

/** A dashboard reference to the platform's git variables, which Railway leaves empty (#548). */
export const RAILWAY_GIT_REFERENCE = /\$\{\{\s*(?:[\w-]+\.)?RAILWAY_GIT_/;

/**
 * Each file that names a RAILWAY_* variable, with its names: distinct ones for a
 * Dockerfile or shell script, every occurrence for code, where any is wrong. No
 * file is left out: the caller compares with RAILWAY_ALLOWED_FILES.
 */
export function railwayTreeHits(files: readonly { path: string; source: string }[]): Record<string, string[]> {
  const hits: Record<string, string[]> = {};
  for (const file of files) {
    const found = SHELL_FILE.test(file.path) ? railwayShellNames(file.source) : railwayEnvHits(file.source);
    if (found.length > 0) hits[file.path] = found;
  }
  return hits;
}

// ── Scan 7: the removed leaderboard secret variable stays gone (#441, spec §8) ──

/**
 * The variable's name, assembled so this file is not itself a hit. Matched in
 * any case and as a substring: a longer name that contains it (a `…S_NOTE`
 * suffix, a prefixed copy) is a leftover of the same variable, so it counts.
 */
export const REMOVED_VARIABLE = ['LEADERBOARD', 'API', 'KEY'].join('_');
const REMOVED_VARIABLE_PATTERN = new RegExp(REMOVED_VARIABLE, 'i');

/**
 * The only places a current file may name the variable. `line` allows that
 * exact line and nothing else in the file; without it the whole file is
 * allowed. Each entry must still be needed: the tree test fails on one that
 * matches nothing.
 */
export type RemovedVariableAllowance = { path: string; line?: string; reason: string };

/** A numbered-list marker at the start of a line: an allowed line is pinned without it, so renumbering steps changes nothing. */
const LIST_NUMBER = /^\d+\. /;

export const REMOVED_VARIABLE_ALLOWED: readonly RemovedVariableAllowance[] = [
  {
    path: 'RELEASE.md',
    line: `**Owner:** delete \`${REMOVED_VARIABLE}\` from the Railway variables of \`backend\`, **in this environment only**,`,
    reason: 'the owner step that deletes the variable has to name it',
  },
  {
    path: 'apps/api/tests/config.test.ts',
    reason: 'pins that the variable, when still set, is ignored by the config schema',
  },
  {
    path: 'apps/api/tests/boot-check.test.ts',
    reason: 'pins that a production boot succeeds with the variable absent or still set',
  },
];

/**
 * Each line naming the removed variable, by file, with `legacy/` and the
 * records excluded and the allowances applied. `used` holds the index of every allowance that
 * excused at least one line.
 */
export function removedVariableHits(
  files: readonly { path: string; text: string }[],
  allowed: readonly RemovedVariableAllowance[] = REMOVED_VARIABLE_ALLOWED
): { hits: Record<string, string[]>; used: Set<number>; scanned: number } {
  const hits: Record<string, string[]> = {};
  const used = new Set<number>();
  let scanned = 0;
  for (const file of files) {
    if (!isScanned(file.path)) continue;
    if (RECORD_DIRS.some((dir) => file.path.startsWith(dir))) continue;
    scanned++;
    if (!REMOVED_VARIABLE_PATTERN.test(file.text)) continue;
    const found = file.text.split('\n').filter((line) => {
      if (!REMOVED_VARIABLE_PATTERN.test(line)) return false;
      const index = allowed.findIndex((entry) => entry.path === file.path && (entry.line === undefined || entry.line === line.replace(LIST_NUMBER, '')));
      if (index < 0) return true;
      used.add(index);
      return false;
    });
    if (found.length > 0) hits[file.path] = found;
  }
  return { hits, used, scanned };
}

// ── Scan 8: images and videos under codev/ stay small (#507) ──

/**
 * The repository merges with merge commits only, so a binary that reaches
 * `develop` stays in its history even after it is deleted. Evidence
 * screenshots belong on a side branch that is never merged, linked from the PR.
 */
export const MEDIA_SCAN_DIR = 'codev/';
export const MEDIA_EXTENSION = /\.(png|jpe?g|gif|webp|mp4|mov|webm)$/i;
export const MEDIA_FILE_CAP_BYTES = 300 * 1024;
export const MEDIA_TOTAL_CAP_BYTES = 2 * 1024 * 1024;

/** Whether scan 8 counts this tracked path: an image or video under `codev/`, extension in any case. */
export const isCodevMedia = (file: string): boolean => file.startsWith(MEDIA_SCAN_DIR) && MEDIA_EXTENSION.test(file);

const kib = (bytes: number): string => `${(bytes / 1024).toFixed(1)} KiB`;

export type MediaScan = {
  /** The media files counted, largest first. */
  media: { path: string; bytes: number }[];
  total: number;
  /** Each media file over the per-file cap, largest first. */
  oversized: { path: string; bytes: number }[];
  overBudget: boolean;
  /** Empty when the tree passes; otherwise what is wrong, the files named, and what to do instead. */
  failure: string;
};

/** Scan 8 over a list of tracked files with their sizes in bytes. Files outside `codev/` or not media are ignored. */
export function codevMediaScan(files: readonly { path: string; bytes: number }[]): MediaScan {
  const media = files.filter((file) => isCodevMedia(file.path)).sort((a, b) => b.bytes - a.bytes || a.path.localeCompare(b.path));
  const total = media.reduce((sum, file) => sum + file.bytes, 0);
  const oversized = media.filter((file) => file.bytes > MEDIA_FILE_CAP_BYTES);
  const overBudget = total > MEDIA_TOTAL_CAP_BYTES;
  const problems: string[] = [];
  if (oversized.length > 0) {
    problems.push(
      `${oversized.length} image/video file(s) under codev/ exceed the ${kib(MEDIA_FILE_CAP_BYTES)} per-file cap:`,
      ...oversized.map((file) => `  ${file.path} (${kib(file.bytes)})`)
    );
  }
  if (overBudget) {
    problems.push(
      `images and videos under codev/ total ${kib(total)}, over the ${kib(MEDIA_TOTAL_CAP_BYTES)} budget; all ${media.length}, largest first:`,
      ...media.map((file) => `  ${file.path} (${kib(file.bytes)})`)
    );
  }
  const failure =
    problems.length === 0
      ? ''
      : [
          ...problems,
          'Merged binaries stay in the history of develop for good, even after deletion.',
          'Keep evidence screenshots on a separate branch that is never merged, and link them from the PR.',
        ].join('\n');
  return { media, total, oversized, overBudget, failure };
}

// ── Scan 9: the terms' text, their date and the version agreed to move together (#484) ──

/** The source text of the terms. apps/frontend's legal.test.ts holds the page to it word for word. */
export const TERMS_SOURCE = 'apps/frontend/constants/__fixtures__/terms.md';

/** A file a scan needs, with LF line endings. Throws when it is missing or empty, so the scan cannot pass on nothing. */
export function requiredText(file: string): string {
  const text = readFileSync(path.resolve(REPO_ROOT, file), 'utf8').replace(/\r\n/g, '\n');
  if (text.trim() === '') throw new Error(`${file} is empty`);
  return text;
}

export const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

export type TermsFacts = {
  /** `CURRENT_TERMS` in apps/api: what an acceptance row stores, and the hash of the text it stands for. */
  version: string;
  recordedSha256: string;
  /** `TERMS.effectiveDate` in apps/frontend: what the app shows, and compares with the server's version. */
  shownDate: string;
  /** `terms.md`, LF line endings. */
  text: string;
};

/** What disagrees, one line each; empty when the text, the date and the version belong together. */
export function termsVersionProblems({ version, recordedSha256, shownDate, text }: TermsFacts): string[] {
  const problems: string[] = [];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(version)) problems.push(`CURRENT_TERMS.version is not a date: ${version}`);
  if (shownDate !== version) problems.push(`the app shows the terms dated ${shownDate}, but CURRENT_TERMS.version is ${version}`);
  const dates = [...text.matchAll(/^Effective Date: *(.*?) *$/gm)].map((match) => match[1]);
  if (dates.length !== 1) problems.push(`the terms carry ${dates.length} "Effective Date:" lines, not one`);
  else if (dates[0] !== version) problems.push(`the terms' text is dated ${dates[0]}, but CURRENT_TERMS.version is ${version}`);
  const actual = sha256(text);
  if (actual !== recordedSha256) {
    problems.push(
      `the terms' text has changed: its SHA-256 is ${actual}, CURRENT_TERMS records ${recordedSha256}. ` +
        'Decide whether everyone must agree again: if so, move the effective date and the version; either way, record the new hash.'
    );
  }
  return problems;
}

// ── Scan 10: the end-to-end job's image is the installed Playwright's (#608) ──

export const E2E_WORKFLOW = '.github/workflows/frontend-e2e.yml';
export const LOCKFILE = 'pnpm-lock.yaml';

const PLAYWRIGHT_IMAGE = /^mcr\.microsoft\.com\/playwright:v(\d+\.\d+\.\d+)-[a-z]+$/;

type Workflow = {
  jobs?: Record<string, { container?: string | { image?: string }; steps?: { run?: string }[] }>;
};
type Lockfile = {
  importers?: Record<string, Record<'dependencies' | 'devDependencies', Record<string, { version: string }> | undefined>>;
};

/**
 * What is wrong between the end-to-end workflow and the lockfile, one line each;
 * empty when the job runs in Playwright's image for the exact version the
 * lockfile installs in apps/frontend, and installs no browser or system package.
 */
export function playwrightImageProblems(workflowText: string, lockfileText: string): { image?: string; installed?: string; problems: string[] } {
  const job = (parse(workflowText) as Workflow | null)?.jobs?.['frontend-e2e'];
  const frontend = (parse(lockfileText) as Lockfile | null)?.importers?.['apps/frontend'];
  const locked = frontend?.devDependencies?.['@playwright/test'] ?? frontend?.dependencies?.['@playwright/test'];
  // pnpm writes the peers it resolved after the version: `1.2.3(react@19.0.0)`.
  const installed = locked?.version.replace(/\(.*$/, '');
  const image = typeof job?.container === 'string' ? job.container : job?.container?.image;
  const problems: string[] = [];
  if (!job) problems.push(`${E2E_WORKFLOW} has no job \`frontend-e2e\``);
  if (!installed) problems.push(`${LOCKFILE} installs no @playwright/test in apps/frontend`);
  if (job && !image) problems.push('the end-to-end job runs in no container image');
  if (image) {
    const version = PLAYWRIGHT_IMAGE.exec(image)?.[1];
    if (!version) problems.push(`the end-to-end job's image is not \`mcr.microsoft.com/playwright:v<version>-<ubuntu>\`: ${image}`);
    else if (installed && version !== installed) {
      problems.push(
        `the end-to-end job's image is Playwright ${version}, but the lockfile installs @playwright/test ${installed}: ` +
          `set the image in ${E2E_WORKFLOW} to v${installed}`
      );
    }
  }
  for (const { run } of job?.steps ?? []) {
    if (run && /\bplaywright(@\S+)?\s+install|\bapt(-get)?\s/.test(run)) problems.push(`the end-to-end job installs what its image already has: ${run.trim()}`);
  }
  return { image, installed, problems };
}

// ── Scan 11: no package version with a known, fixed advisory comes back (#610) ──

/** Versions of `name` from `from` (inclusive) to `fixed` (exclusive) are vulnerable. */
export type VulnerableRange = { name: string; from: string; fixed: string };

/**
 * The union of each package's advisory ranges, one line per release line that is
 * installed here or that an upgrade could bring in, as its maintainers published them (github.com/<repo>/security/advisories,
 * read 2026-12-29). Dependabot and `pnpm audit` learn of an advisory only when
 * GitHub's own database lists it, which can be weeks later.
 */
export const VULNERABLE: VulnerableRange[] = [
  { name: 'undici', from: '0.0.0', fixed: '6.29.2' },
  { name: 'undici', from: '7.0.0', fixed: '7.30.4' },
  { name: 'undici', from: '8.0.0', fixed: '8.14.1' },
  { name: 'ws', from: '7.0.0', fixed: '7.5.16' },
  { name: 'ws', from: '8.0.0', fixed: '8.23.4' },
  { name: 'node-forge', from: '0.0.0', fixed: '1.6.0' },
  // GHSA-9qjg-mfqr-5gqq starts at 1.11.0; the override's GHSA-mc5p-3gj7-h877 at 1.26.0.
  { name: 'es-toolkit', from: '1.11.0', fixed: '1.53.1' },
  { name: 'hono', from: '0.0.0', fixed: '4.13.28' },
  { name: 'hono', from: '5.0.0', fixed: '5.0.5' },
];

/** Compares the numbers of two versions; a pre-release counts as its release. */
function compareVersions(a: string, b: string): number {
  const parts = (version: string) => {
    const match = /^(\d+)\.(\d+)\.(\d+)(?:[-+]|$)/.exec(version);
    if (!match) throw new Error(`not a version: ${version}`);
    return match.slice(1).map(Number);
  };
  const [left, right] = [parts(a), parts(b)];
  return left.map((part, i) => part - right[i]!).find((difference) => difference !== 0) ?? 0;
}

/** Every version the lockfile holds of the packages in `ranges`, and the vulnerable ones among them. */
export function vulnerableVersions(lockfileText: string, ranges = VULNERABLE): { packages: number; held: string[]; vulnerable: string[] } {
  const keys = Object.keys((parse(lockfileText) as { packages?: Record<string, unknown> } | null)?.packages ?? {});
  const held: string[] = [];
  const vulnerable: string[] = [];
  for (const key of keys) {
    const at = key.lastIndexOf('@');
    const [name, version] = [key.slice(0, at), key.slice(at + 1)];
    const lines = ranges.filter((range) => range.name === name);
    if (lines.length > 0) held.push(key);
    for (const range of lines) {
      if (compareVersions(version, range.from) >= 0 && compareVersions(version, range.fixed) < 0) {
        vulnerable.push(`${key} (fixed in ${range.fixed})`);
      }
    }
  }
  return { packages: keys.length, held, vulnerable };
}
