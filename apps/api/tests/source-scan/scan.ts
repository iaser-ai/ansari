// Source scans for spec 300 (plan phase 9): the legacy auth model is gone from
// runtime code and stays gone. The scanner reads code through the TypeScript
// parser, so comments never count: a column named in a comment is not a query.
//
// Scans 6 and 7 are not here (issue #458): they read every app or every tracked
// file, so they live in apps/repo-scans, whose test task is never cached. A
// scan belongs here only if every file it reads is an input in ../../turbo.json.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

export const REPO_ROOT = path.resolve(__dirname, '../../../..');

const SOURCE_FILE = /\.(ts|tsx|js|mjs|cjs)$/;

/**
 * A repo-relative path with `/` separators, which the scans compare against literals.
 * Windows' path.join uses `\`; other platforms already do, so the path passes through.
 */
export function toPosixPath(rel: string): string {
  return process.platform === 'win32' ? rel.split(path.sep).join('/') : rel;
}

/** Every source file under `dir` (repo-relative), skipping build output and dependencies. */
export function sourceFiles(dir: string): string[] {
  const abs = path.join(REPO_ROOT, dir);
  return readdirSync(abs).flatMap((name) => {
    if (name === 'node_modules' || name === 'dist' || name.startsWith('.next')) return [];
    const rel = path.join(dir, name);
    if (statSync(path.join(REPO_ROOT, rel)).isDirectory()) return sourceFiles(rel);
    return SOURCE_FILE.test(name) ? [toPosixPath(rel)] : [];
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

// ── Scan 5: apps/api has no WhatsApp-specific code (spec 329), as narrowed by spec 360 ──

/**
 * Spec 329's invariant: apps/api serves a WhatsApp user exactly as a web user,
 * so the exchange token passes `requireUser` unchanged and the core backend
 * carries no WhatsApp-aware code. The scope is apps/api's runtime source
 * (`src/`, `lib/`); its tests are outside it, since the contract test names
 * `registered_via = 'whatsapp'`. Comments count: a branch planned in a comment
 * is WhatsApp code in waiting.
 *
 * SUPERSEDED IN PART by spec 360 (non-streaming WhatsApp answer endpoint).
 * Spec 360 deliberately breaks the "no WhatsApp code" rule for one reason: the
 * WhatsApp answer must be formatted by the model from the first token (WhatsApp
 * markup, chunking, citations), which is intrinsic to generation and cannot be
 * layered on afterward without re-streaming. Spec 360 therefore introduces a
 * WhatsApp-specific system prompt + response schema and a dedicated
 * non-streaming endpoint — but the facilitator CORE stays source-agnostic: the
 * route passes the WhatsApp prompt/schema through a generic `output` option, so
 * `lib/facilitator/agent.ts` and `lib/ai/gemini-client.ts` carry no WhatsApp
 * identifier. Only the prompt file and the route are the sanctioned exception;
 * the guard still protects the rest of apps/api (including the facilitator
 * core), so any OTHER WhatsApp-aware line fails the build. The allow-list below
 * is exhaustive and each entry cites spec 360.
 */
export const WHATSAPP_SCAN_DIRS = ['apps/api/src/', 'apps/api/lib/'] as const;

/**
 * Files where spec 360 sanctions WhatsApp-specific code. Each is a deliberate,
 * reviewed exception to spec 329's invariant (see the block comment above).
 * Keep this list minimal: a new entry needs a spec that justifies it.
 */
export const WHATSAPP_SCAN_ALLOWLIST: ReadonlySet<string> = new Set([
  'apps/api/lib/ai/prompts/facilitator-whatsapp.ts', // spec 360: WhatsApp system prompt + response schema
  'apps/api/src/app/api/v2/chat/complete/route.ts', // spec 360: non-streaming endpoint
]);

const WHATSAPP = /whatsapp/i;

export function isInWhatsappScanScope(rel: string): boolean {
  const posix = rel.split(path.sep).join('/');
  return WHATSAPP_SCAN_DIRS.some((dir) => posix.startsWith(dir));
}

/** Every in-scope line naming WhatsApp (any case), by file; out-of-scope and allow-listed files are skipped. */
export function whatsappHits(files: readonly { path: string; source: string }[]): Record<string, string[]> {
  const hits: Record<string, string[]> = {};
  for (const file of files) {
    const posix = file.path.split(path.sep).join('/');
    if (!isInWhatsappScanScope(file.path)) continue;
    if (WHATSAPP_SCAN_ALLOWLIST.has(posix)) continue;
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
  return [...apps, ...dirs('packages')]
    .filter((rel) => existsSync(path.join(REPO_ROOT, rel)))
    .map(toPosixPath);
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
