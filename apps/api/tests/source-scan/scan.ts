// Source scans for spec 300 (plan phase 9): the legacy auth model is gone from
// runtime code and stays gone. The scanner reads code through the TypeScript
// parser, so comments never count: a column named in a comment is not a query.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

export const REPO_ROOT = path.resolve(__dirname, '../../../..');

const SOURCE_FILE = /\.(ts|tsx|js|mjs|cjs)$/;

/** Every source file under `dir` (repo-relative), skipping build output and dependencies. */
export function sourceFiles(dir: string): string[] {
  const abs = path.join(REPO_ROOT, dir);
  return readdirSync(abs).flatMap((name) => {
    if (name === 'node_modules' || name === 'dist' || name.startsWith('.next')) return [];
    const rel = path.join(dir, name);
    if (statSync(path.join(REPO_ROOT, rel)).isDirectory()) return sourceFiles(rel);
    return SOURCE_FILE.test(name) ? [rel] : [];
  });
}

export function readSource(rel: string): string {
  return readFileSync(path.join(REPO_ROOT, rel), 'utf8');
}

function parse(source: string): ts.SourceFile {
  return ts.createSourceFile('scan.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}

/**
 * The text of every string and template literal, templates with their `${…}`
 * placeholders as written (so `sql\`SELECT * FROM ${users}\`` reads as such).
 */
export function literalTexts(source: string): string[] {
  const texts: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node)) {
      texts.push(node.getText());
      if (ts.isTemplateExpression(node)) ts.forEachChild(node, visit);
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(parse(source));
  return texts;
}

/** The code with every comment removed: identifiers, literals and punctuation only. */
export function codeWithoutComments(source: string): string {
  return ts.createPrinter({ removeComments: true }).printFile(parse(source));
}

// ── Scan 1: no legacy auth column, no `tokens` table, no SELECT * on users ──

const LEGACY_COLUMN = /\b(password_hash|is_admin|session_version)\b/i;
const TOKENS_TABLE = /\b(?:from|join|into|update|table|truncate)\s+(?:"?public"?\s*\.\s*)?"?tokens"?(?![\w"])/i;
const SELECT_STAR_USERS =
  /\bselect\s+(?:"?\w+"?\s*\.\s*)?\*\s+from\s+(?:\$\{\s*users\s*\}|(?:"?public"?\s*\.\s*)?"?users"?(?![\w"]))/i;

/** Raw-SQL hits in one file's literals: legacy columns, the `tokens` table, `SELECT *` on users. */
export function legacySqlHits(source: string): string[] {
  return literalTexts(source).filter(
    (text) => LEGACY_COLUMN.test(text) || TOKENS_TABLE.test(text) || SELECT_STAR_USERS.test(text)
  );
}

// ── Scan 2: one DATABASE_URL per service, no literal connection string ──

const SPLIT_DB_URL = /\b(?:APP|AUTH)_DATABASE_URL\b/;
const POSTGRES_URL = /postgres(?:ql)?:\/\//i;

/** Hits in one file: a named APP_/AUTH_DATABASE_URL in code, or a literal postgres:// URL. */
export function databaseUrlHits(source: string): string[] {
  const hits: string[] = [];
  const code = codeWithoutComments(source);
  const named = code.match(new RegExp(SPLIT_DB_URL.source, 'g'));
  if (named) hits.push(...named);
  hits.push(...literalTexts(source).filter((text) => POSTGRES_URL.test(text)));
  return hits;
}

/**
 * The cutover scripts are the one place both databases are named (the copy
 * reads one and writes the other), so they are excluded, by path, and only them.
 */
export const CUTOVER_SCRIPTS_DIR = 'apps/auth/scripts/cutover/';

export function isExcludedFromDatabaseUrlScan(rel: string): boolean {
  return rel.split(path.sep).join('/').startsWith(CUTOVER_SCRIPTS_DIR);
}

// ── Scan 3: apps/api never imports or depends on better-auth or @ansari/auth ──

const AUTH_IMPORT =
  /(?:\bfrom\s+|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)['"](?:better-auth|@better-auth\/[^'"]+|@ansari\/auth)(?:\/[^'"]*)?['"]/;
const AUTH_PACKAGE = /^(?:better-auth|@better-auth\/.+|@ansari\/auth)$/;

/** Import hits in one file (comments excluded). */
export function authImportHits(source: string): string[] {
  const code = codeWithoutComments(source);
  const match = code.match(new RegExp(AUTH_IMPORT.source, 'g'));
  return match ?? [];
}

/** Dependency hits in a package.json's dependency maps. */
export function authDependencyHits(pkg: Record<string, unknown>): string[] {
  const maps = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];
  return maps.flatMap((key) =>
    Object.keys((pkg[key] as Record<string, string> | undefined) ?? {}).filter((name) => AUTH_PACKAGE.test(name))
  );
}

// ── Scan 4: the removed internal hop stays gone (owner amendment 2026-10-17) ──

/**
 * The names the shared-secret hop used: its env vars, its headers and their
 * constants, the internal port and rate-limit mode, Railway's private-network
 * host, and the /internal routes.
 */
const REMOVED_HOP: readonly RegExp[] = [
  /\bAUTH_INTERNAL_(?:SECRET|URL)\b/,
  /\bINTERNAL_PORT\b/,
  /\bAUTH_RATE_LIMIT_MODE\b/,
  // apps/auth's admin list (H-7). apps/api's legacy variable of the same name
  // lives only on the backend service until the contract PR, never in code.
  /\bADMIN_EMAILS\b/,
  /\bINTERNAL_AUTH_HEADER\b/,
  /\bFORWARDED_IP_HEADER\b/,
  /x-ansari-internal-auth/i,
  /x-ansari-forwarded-client-ip/i,
  // The removed internal listener on Railway's private network. The cutover scripts name
  // `<name>.railway.internal` database hosts (H-8): those are not the hop.
  /\.railway\.internal:3101\b/i,
  /['"`]\/internal(?:\/|['"`])/,
];

/** Hits in code (comments stripped): any name of the removed internal hop. */
export function removedHopHits(source: string): string[] {
  return removedHopTextHits(codeWithoutComments(source));
}

/** The same patterns over plain text, comments included (config files, Dockerfiles). */
export function removedHopTextHits(text: string): string[] {
  return text.split('\n').filter((line) => REMOVED_HOP.some((re) => re.test(line)));
}

// ── Scan 5: apps/api has no WhatsApp-specific code (spec 329) ──

/**
 * apps/api serves a WhatsApp user exactly as a web user: the exchange token
 * passes `requireUser` unchanged. The scope is apps/api's runtime source
 * (`src/`, `lib/`); its tests are outside it, since the contract test names
 * `registered_via = 'whatsapp'`. Comments count: a branch planned in a comment
 * is WhatsApp code in waiting.
 */
export const WHATSAPP_SCAN_DIRS = ['apps/api/src/', 'apps/api/lib/'] as const;

const WHATSAPP = /whatsapp/i;

export function isInWhatsappScanScope(rel: string): boolean {
  const posix = rel.split(path.sep).join('/');
  return WHATSAPP_SCAN_DIRS.some((dir) => posix.startsWith(dir));
}

/** Every in-scope line naming WhatsApp (any case), by file; out-of-scope files are skipped. */
export function whatsappHits(files: readonly { path: string; source: string }[]): Record<string, string[]> {
  const hits: Record<string, string[]> = {};
  for (const file of files) {
    if (!isInWhatsappScanScope(file.path)) continue;
    const found = file.source.split('\n').filter((line) => WHATSAPP.test(line));
    if (found.length > 0) hits[file.path] = found;
  }
  return hits;
}

// ── Scan 6: no code reads a RAILWAY_* variable (owner directive 2026-11-12) ──

/**
 * Our code reads only our own names; the hosting platform's are mapped in its
 * dashboard (owner, 2026-11-12, via main, #314). Any `RAILWAY_*` name in code
 * counts, whatever the access path (`process.env.X`, `process.env['X']`, or a
 * helper taking the name as a string, as apps/mcp's `setting(env, 'X')` does);
 * comments do not, since docs explaining the rule name the variables.
 */
const RAILWAY_NAME = /\bRAILWAY_[A-Z0-9_]+\b/g;

/** Each RAILWAY_* name the code (comments removed) mentions, in order. */
export function railwayEnvHits(source: string): string[] {
  return codeWithoutComments(source).match(RAILWAY_NAME) ?? [];
}

/**
 * The trees scan 6 covers (#377): every app's `src/` and `lib/`, and every
 * package under `packages/`. A directory that does not exist is skipped, so
 * a new app or package joins the scan without an edit here.
 */
export function railwayScanDirs(): string[] {
  const dirs = (parent: string) =>
    readdirSync(path.join(REPO_ROOT, parent))
      .map((name) => path.join(parent, name))
      .filter((rel) => statSync(path.join(REPO_ROOT, rel)).isDirectory());
  const apps = dirs('apps').flatMap((app) => [path.join(app, 'src'), path.join(app, 'lib')]);
  return [...apps, ...dirs('packages')].filter((rel) => existsSync(path.join(REPO_ROOT, rel)));
}

/** Each file whose code names a RAILWAY_* variable, with the names it names. No file is exempt. */
export function railwayTreeHits(files: readonly { path: string; source: string }[]): Record<string, string[]> {
  const hits: Record<string, string[]> = {};
  for (const file of files) {
    const found = railwayEnvHits(file.source);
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
 * Historical records, excluded by path: they describe the variable as it was,
 * and rewriting them would falsify the record (spec 441 §8).
 */
export const REMOVED_VARIABLE_RECORD_DIRS = [
  'codev/specs/',
  'codev/plans/',
  'codev/reviews/',
  'codev/state/',
  'codev/projects/',
] as const;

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

/** Every file git tracks, repo-relative with `/` separators. Throws when git cannot answer. */
export function trackedFiles(): string[] {
  const result = spawnSync('git', ['ls-files', '-z'], { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`git ls-files failed: ${result.error?.message ?? result.stderr}`);
  return result.stdout.split('\0').filter((file) => file.length > 0);
}

/**
 * Each line naming the removed variable, by file, with the records excluded
 * and the allowances applied. `used` holds the index of every allowance that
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
    if (REMOVED_VARIABLE_RECORD_DIRS.some((dir) => file.path.startsWith(dir))) continue;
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
