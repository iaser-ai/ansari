// Source scans for #479: a later route or log line goes through the reporting
// module (lib/report/) or fails here.
//
//   1. no server file outside lib/report/ writes to `console` or sends to
//      Sentry itself;
//   2. every route handler is exported through `withReporting`, and the
//      middleware through `withReportingSync`;
//   3. no server file outside lib/report/ builds an answer with a 5xx status,
//      or writes a failure into a stream, itself.
//
// Like ./source-scan.test.ts, each scan reads code through the TypeScript
// parser (a word in a comment or a string is not a call), is shown to catch a
// planted line and to pass a near-miss before it is trusted on the tree, and
// prints its hit counts.
//
// What a scan of the text cannot see (a status held in a variable, a response
// built by a helper elsewhere) the route wrapper sees at run time, and the
// suite guard (tests/setup/unreported-guard.ts) fails the test that did it.
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { readSource, sourceFiles } from './scan';

const posix = (rel: string) => rel.split(path.sep).join('/');

function parse(source: string): ts.SourceFile {
  return ts.createSourceFile('scan.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}

function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  ts.forEachChild(node, (child) => walk(child, visit));
}

const line = (file: ts.SourceFile, node: ts.Node) =>
  `${file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1}: ${node.getText(file).split('\n')[0]!.slice(0, 100)}`;

/** A client component: its first statement is the `'use client'` directive. */
export function isClientComponent(source: string): boolean {
  const first = parse(source).statements[0];
  return (
    first !== undefined &&
    ts.isExpressionStatement(first) &&
    ts.isStringLiteral(first.expression) &&
    first.expression.text === 'use client'
  );
}

// ── Scan 1: `console` and Sentry's sending calls ──

const SENTRY_MODULE = /^@sentry\//;
const SENTRY_SEND = /^(?:capture[A-Z]\w*|addBreadcrumb)$/;

/**
 * Every use of `console` as a value, every `capture…` or `addBreadcrumb` reached
 * through a name imported from a Sentry package, and every import of one of
 * those by name. `Sentry.setTag`, `setUser` and `withScope` put context on the
 * scope and send nothing: they are not hits.
 */
export function directReportingHits(source: string): string[] {
  const file = parse(source);
  const hits: string[] = [];
  const sentryNames = new Set<string>();
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    if (!SENTRY_MODULE.test(statement.moduleSpecifier.text)) continue;
    const clause = statement.importClause;
    if (!clause || clause.isTypeOnly) continue;
    if (clause.name) sentryNames.add(clause.name.text);
    const bindings = clause.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) sentryNames.add(bindings.name.text);
    if (bindings && ts.isNamedImports(bindings)) {
      for (const element of bindings.elements) {
        if (!element.isTypeOnly && SENTRY_SEND.test((element.propertyName ?? element.name).text)) hits.push(line(file, element));
      }
    }
  }
  walk(file, (node) => {
    if (ts.isIdentifier(node) && node.text === 'console') {
      const parent = node.parent;
      const isName =
        (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
        (ts.isPropertyAssignment(parent) && parent.name === node) ||
        (ts.isPropertySignature(parent) && parent.name === node) ||
        (ts.isBindingElement(parent) && parent.propertyName === node);
      if (!isName) hits.push(line(file, parent));
    }
    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      sentryNames.has(node.expression.text) &&
      SENTRY_SEND.test(node.name.text)
    ) {
      hits.push(line(file, node.parent));
    }
    if (
      ts.isElementAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      sentryNames.has(node.expression.text)
    ) {
      hits.push(line(file, node));
    }
  });
  return hits;
}

// ── Scan 2: every handler is exported through the wrapper ──

const HTTP_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD']);
const WRAPPER_MODULE = '@/lib/report/route';

const hasExport = (node: ts.Node) =>
  ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword);

function importedFromWrapperModule(file: ts.SourceFile, name: string): boolean {
  return file.statements.some(
    (statement) =>
      ts.isImportDeclaration(statement) &&
      ts.isStringLiteral(statement.moduleSpecifier) &&
      statement.moduleSpecifier.text === WRAPPER_MODULE &&
      statement.importClause?.namedBindings !== undefined &&
      ts.isNamedImports(statement.importClause.namedBindings) &&
      statement.importClause.namedBindings.elements.some((e) => e.name.text === name && e.propertyName === undefined)
  );
}

/**
 * In one module, the exports named in `names`: `wrapped` holds those of the form
 * `export const NAME = <wrapper>(…)`, with the wrapper imported under its own
 * name from lib/report/route; `hits` holds every other way of exporting one
 * (a function, another initializer, a re-export, `export *`).
 */
export function exportScan(
  source: string,
  names: ReadonlySet<string>,
  wrapper: string
): { wrapped: string[]; hits: string[] } {
  const file = parse(source);
  const wrapped: string[] = [];
  const hits: string[] = [];
  const wrapperImported = importedFromWrapperModule(file, wrapper);
  for (const statement of file.statements) {
    if (ts.isExportDeclaration(statement)) {
      if (!statement.exportClause) hits.push(line(file, statement));
      else if (ts.isNamedExports(statement.exportClause)) {
        for (const element of statement.exportClause.elements) {
          if (names.has(element.name.text)) hits.push(line(file, statement));
        }
      } else hits.push(line(file, statement));
    }
    if (ts.isExportAssignment(statement)) hits.push(line(file, statement));
    if (!hasExport(statement)) continue;
    if (ts.isFunctionDeclaration(statement)) {
      const isDefault = (ts.getModifiers(statement) ?? []).some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);
      if ((statement.name && names.has(statement.name.text)) || (isDefault && names.has('default'))) hits.push(line(file, statement));
    }
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name)) {
        hits.push(line(file, statement));
        continue;
      }
      if (!names.has(declaration.name.text)) continue;
      const init = declaration.initializer;
      const isWrapped =
        wrapperImported &&
        (statement.declarationList.flags & ts.NodeFlags.Const) !== 0 &&
        init !== undefined &&
        ts.isCallExpression(init) &&
        ts.isIdentifier(init.expression) &&
        init.expression.text === wrapper;
      if (isWrapped) wrapped.push(declaration.name.text);
      else hits.push(line(file, statement));
    }
  }
  return { wrapped, hits };
}

// ── Scan 3: a 5xx answer or a stream failure built outside the module ──

const RESPONSE_BUILDER = /^(?:(?:Next)?Response(?:\.json)?|createErrorResponse)$/;

function isServerErrorStatus(node: ts.Node): boolean {
  if (!ts.isNumericLiteral(node)) return false;
  const value = Number(node.text);
  return Number.isInteger(value) && value >= 500 && value <= 599;
}

const propertyNamed = (node: ts.ObjectLiteralElementLike, name: string) =>
  (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) &&
  (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) &&
  node.name.text === name;

/**
 * - a number from 500 to 599 anywhere in the arguments of `new Response(…)`,
 *   `new NextResponse(…)`, `Response.json(…)`, `NextResponse.json(…)` or
 *   `createErrorResponse(…)`;
 * - `status: 5xx` in an object that is not the description `failureAnswer`
 *   takes (which carries a `shape`);
 * - a stream failure written by hand: the event-stream frame
 *   `{ type: 'error', message }`, a text that appends `\n\nError: `, or a
 *   call of `controller.error(…)`.
 */
export function handBuiltFailureHits(source: string): string[] {
  const file = parse(source);
  const hits = new Set<string>();
  walk(file, (node) => {
    if ((ts.isCallExpression(node) || ts.isNewExpression(node)) && RESPONSE_BUILDER.test(node.expression.getText(file))) {
      for (const argument of node.arguments ?? []) {
        walk(argument, (inner) => {
          if (isServerErrorStatus(inner)) hits.add(line(file, node));
        });
      }
    }
    if (ts.isObjectLiteralExpression(node)) {
      const has = (name: string) => node.properties.some((p) => propertyNamed(p, name));
      const status = node.properties.find((p) => propertyNamed(p, 'status'));
      if (status && ts.isPropertyAssignment(status) && isServerErrorStatus(status.initializer) && !has('shape')) {
        hits.add(line(file, status));
      }
      const type = node.properties.find((p) => propertyNamed(p, 'type'));
      if (
        type &&
        ts.isPropertyAssignment(type) &&
        ts.isStringLiteralLike(type.initializer) &&
        type.initializer.text === 'error' &&
        has('message')
      ) {
        hits.add(line(file, node));
      }
    }
    if (
      (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node)) &&
      /(?:\\n|\n){2}Error: /.test(node.getText(file))
    ) {
      hits.add(line(file, node));
    }
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'error' &&
      ts.isIdentifier(node.expression.expression) &&
      node.expression.expression.text === 'controller'
    ) {
      hits.add(line(file, node));
    }
  });
  return [...hits];
}

// ── The tree ──

const REPORT_MODULE = 'apps/api/lib/report/';
const ALL_FILES = [...sourceFiles('apps/api/src'), ...sourceFiles('apps/api/lib')].map(posix);
const CLIENT_FILES = ALL_FILES.filter((file) => isClientComponent(readSource(file)));
const SERVER_FILES = ALL_FILES.filter((file) => !CLIENT_FILES.includes(file));
const OUTSIDE_MODULE = SERVER_FILES.filter((file) => !file.startsWith(REPORT_MODULE));
// Next reads a `route.ts` under the app directory only (lib/report/route.ts is the wrapper).
const ROUTE_FILES = ALL_FILES.filter((file) => file.startsWith('apps/api/src/') && /\/route\.(?:ts|tsx|js|mjs)$/.test(file));
const MIDDLEWARE = 'apps/api/src/middleware.ts';

function scanTree(files: string[], scan: (source: string) => string[]): Record<string, string[]> {
  const hits: Record<string, string[]> = {};
  for (const file of files) {
    const found = scan(readSource(file));
    if (found.length > 0) hits[file] = found;
  }
  return hits;
}

function print(name: string, files: number, hits: Record<string, string[]>, more = ''): void {
  const count = Object.values(hits).reduce((n, h) => n + h.length, 0);
  console.info(`[reporting-scan] ${name}: ${count} hits in ${files} files${more}`);
}

describe('what the scans read', () => {
  it('is the whole of apps/api/src and apps/api/lib, less the client components', () => {
    // Floors, so an empty walk cannot pass: the tree held more than these when
    // the scans were written.
    expect(SERVER_FILES.length).toBeGreaterThanOrEqual(80);
    expect(OUTSIDE_MODULE.length).toBe(SERVER_FILES.length - SERVER_FILES.filter((f) => f.startsWith(REPORT_MODULE)).length);
    expect(SERVER_FILES.filter((f) => f.startsWith(REPORT_MODULE)).length).toBeGreaterThanOrEqual(6);
    // The skipped files are named: a server file marked as a client component
    // by mistake would leave the scans unseen, so the list is exact.
    expect(CLIENT_FILES).toEqual(['apps/api/src/app/admin/analytics/charts.tsx', 'apps/api/src/app/admin/analytics/page.tsx']);
    console.info(
      `[reporting-scan] files: ${SERVER_FILES.length} server (${OUTSIDE_MODULE.length} outside lib/report), ${CLIENT_FILES.length} client skipped`
    );
  });

  it('tells a client component by its directive, not by the words', () => {
    expect(isClientComponent("'use client';\nexport const a = 1;")).toBe(true);
    expect(isClientComponent('"use client"\nexport const a = 1;')).toBe(true);
    expect(isClientComponent("// 'use client'\nexport const a = 1;")).toBe(false);
    expect(isClientComponent("export const a = 'use client';")).toBe(false);
    expect(isClientComponent("import x from 'y';\n'use client';")).toBe(false);
  });
});

describe('scan 1: no server file outside lib/report writes to console or sends to Sentry', () => {
  it('catches planted lines', () => {
    const bad = [
      "console.error('[route] failed', error);",
      "console.warn('x');",
      'console.log(value);',
      'const write = console.error; write(1);',
      "console['error']('x');",
      'const { error } = console;',
      "import * as Sentry from '@sentry/nextjs';\nSentry.captureException(error);",
      "import * as Sentry from '@sentry/nextjs';\nSentry.captureMessage('x', 'warning');",
      "import * as Sentry from '@sentry/nextjs';\nSentry.addBreadcrumb({ message: 'x' });",
      "import * as S from '@sentry/nextjs';\nS.captureException(error);",
      "import * as Sentry from '@sentry/nextjs';\nconst send = Sentry.captureException;",
      "import * as Sentry from '@sentry/nextjs';\nSentry['captureException'](error);",
      "import { captureException } from '@sentry/nextjs';\ncaptureException(error);",
      "import { captureMessage as say } from '@sentry/nextjs';\nsay('x');",
      "import { addBreadcrumb } from '@sentry/core';",
    ];
    for (const source of bad) expect({ source, hits: directReportingHits(source).length > 0 }).toEqual({ source, hits: true });
  });

  it('passes near-misses', () => {
    const good = [
      "// console.error('x') was here",
      "/* Sentry.captureException(error) */ export const a = 1;",
      "const text = 'console.error and Sentry.captureException';",
      'const note = `call console.warn`;',
      "import * as Sentry from '@sentry/nextjs';\nSentry.setTag('client', id);",
      "import * as Sentry from '@sentry/nextjs';\nSentry.setUser({ id });",
      "import * as Sentry from '@sentry/nextjs';\nSentry.withScope((scope) => { scope.setContext('a', {}); });",
      "import type { ErrorEvent } from '@sentry/nextjs';",
      "import { logLine } from '@/lib/report';\nlogLine('warn', 'x');",
      'const options = { console: true }; use(options.console);',
      'tracker.captureException(error);',
      "import { captureException } from './my-own';\ncaptureException(error);",
    ];
    for (const source of good) expect({ source, hits: directReportingHits(source) }).toEqual({ source, hits: [] });
  });

  it('the tree has none', () => {
    const hits = scanTree(OUTSIDE_MODULE, directReportingHits);
    print('scan 1 (console and Sentry outside lib/report)', OUTSIDE_MODULE.length, hits);
    expect(hits).toEqual({});
    // The module itself is where they are: the scan does see them there.
    const inside = scanTree(SERVER_FILES.filter((f) => f.startsWith(REPORT_MODULE)), directReportingHits);
    print('scan 1, inside lib/report (expected there)', Object.keys(inside).length, inside);
    expect(Object.keys(inside)).toContain('apps/api/lib/report/index.ts');
  });
});

describe('scan 2: every route handler and the middleware are exported through the wrapper', () => {
  const header = "import { withReporting } from '@/lib/report/route';\n";

  it('catches planted lines', () => {
    const bad = [
      'export async function GET() { return new Response(null); }',
      'export function POST() {}',
      'export const GET = async () => new Response(null);',
      `${header}const handler = withReporting(place, run);\nexport { handler as GET };`,
      `${header}export const GET = other(withReporting(place, run));`,
      `${header}export let GET = withReporting(place, run);`,
      "export { GET } from './other';",
      "export * from './other';",
      // The wrapper's name without the wrapper: a local function, or another module's.
      'const withReporting = (p, f) => f;\nexport const GET = withReporting(place, run);',
      "import { withReporting } from './mine';\nexport const GET = withReporting(place, run);",
      "import { other as withReporting } from '@/lib/report/route';\nexport const GET = withReporting(place, run);",
      `${header}export const { GET } = handlers;`,
    ];
    for (const source of bad) {
      expect({ source, hits: exportScan(source, HTTP_METHODS, 'withReporting').hits.length > 0 }).toEqual({ source, hits: true });
    }
  });

  it('passes near-misses', () => {
    const good = [
      `${header}export const GET = withReporting(place, async function GET() { return new Response(null); });`,
      `${header}export const GET = withReporting(a, f);\nexport const POST = withReporting(b, g);`,
      `${header}export const dynamic = 'force-dynamic';\nexport const GET = withReporting(a, f);`,
      `${header}async function GET() {}\nexport const POST = withReporting(a, GET);`,
      `${header}// export async function GET() {}\nexport const GET = withReporting(a, f);`,
      `${header}export function helper() {}\nexport type Body = { a: 1 };\nexport const GET = withReporting(a, f);`,
    ];
    for (const source of good) {
      expect({ source, hits: exportScan(source, HTTP_METHODS, 'withReporting').hits }).toEqual({ source, hits: [] });
    }
    expect(exportScan(good[1]!, HTTP_METHODS, 'withReporting').wrapped).toEqual(['GET', 'POST']);
  });

  it('the tree: every handler of every route file', () => {
    const hits: Record<string, string[]> = {};
    let handlers = 0;
    for (const file of ROUTE_FILES) {
      const scan = exportScan(readSource(file), HTTP_METHODS, 'withReporting');
      handlers += scan.wrapped.length;
      if (scan.hits.length > 0) hits[file] = scan.hits;
      // A route file with no handler at all would be a file the scan misread.
      expect({ file, handlers: scan.wrapped.length + scan.hits.length > 0 }).toEqual({ file, handlers: true });
    }
    print('scan 2 (handlers not exported through withReporting)', ROUTE_FILES.length, hits, `; ${handlers} wrapped handlers`);
    expect(hits).toEqual({});
    expect(ROUTE_FILES.length).toBeGreaterThanOrEqual(24);
    expect(handlers).toBeGreaterThanOrEqual(33);
    // Every `route.ts` is under the app directory, where Next reads it.
    for (const file of ROUTE_FILES) expect(file.startsWith('apps/api/src/app/')).toBe(true);
  });

  it('the middleware', () => {
    const names = new Set(['middleware', 'default']);
    const scan = exportScan(readSource(MIDDLEWARE), names, 'withReportingSync');
    expect(scan).toEqual({ wrapped: ['middleware'], hits: [] });
    expect(exportScan('export function middleware(request) { return next(); }', names, 'withReportingSync').hits).toHaveLength(1);
    expect(exportScan('export default function middleware() {}', names, 'withReportingSync').hits).toHaveLength(1);
    expect(exportScan('export default function (request) { return next(); }', names, 'withReportingSync').hits).toHaveLength(1);
    expect(exportScan('export default middleware;', names, 'withReportingSync').hits).toHaveLength(1);
    // There is one middleware file, the one scanned.
    expect(ALL_FILES.filter((f) => /\/middleware\.(ts|tsx|js|mjs)$/.test(f))).toEqual([MIDDLEWARE]);
  });
});

describe('scan 3: no server file outside lib/report builds a 5xx answer or writes a stream failure', () => {
  it('catches planted lines', () => {
    const bad = [
      "return NextResponse.json({ detail: 'Failed' }, { status: 500 });",
      "return NextResponse.json({ error: 'Upstream' }, { status: 502 });",
      'return new Response(null, { status: 503 });',
      "return new NextResponse('x', { status: 599, headers });",
      "return Response.json({ detail: 'x' }, { status: 500 });",
      "return createErrorResponse('Internal server error', 500);",
      "return createErrorResponse('x', failed ? 503 : 404);",
      'const init = { status: 500 };',
      "const init = { status: 503, headers: { 'Retry-After': '1' } };",
      "controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'error', message: text })}\\n\\n`));",
      "const frame = { type: 'error', message };",
      'controller.enqueue(encoder.encode(`\\n\\nError: ${message}`));',
      "const tail = '\\n\\nError: something';",
      'controller.error(error);',
    ];
    for (const source of bad) expect({ source, hits: handBuiltFailureHits(source).length > 0 }).toEqual({ source, hits: true });
  });

  it('passes near-misses', () => {
    const good = [
      "return NextResponse.json({ detail: 'Not found' }, { status: 404 });",
      "return createErrorResponse('Invalid', 400);",
      'return new Response(null, { status: 429 });',
      '// return NextResponse.json({}, { status: 500 });',
      "const text = 'NextResponse.json({}, { status: 500 })';",
      "return failureAnswer(place, { error }, { shape: 'detail', status: 500 }, 'Internal server error');",
      "const failed = { shape: 'openai-error', status: 503, type: 'server_error', code: 'x' } as const;",
      'if (response.status >= 400 && response.status < 500) return invalid;',
      'if (numericStatus === 500 || numericStatus === 503) return true;',
      'const RETRY_BASE_DELAY_MS = 500;',
      'return detail.slice(0, 500);',
      "yield { type: 'error', data: 'No user message', failure: { condition: 'NoUserMessage' } };",
      "type Event = { type: 'error'; message: string };",
      "const label = 'Error: not a stream tail';",
      'controller.enqueue(data); controller.close();',
      'logger.error(1);',
      "return failureAnswer(place, failure, { shape: 'sse-error-event' }, text);",
    ];
    for (const source of good) expect({ source, hits: handBuiltFailureHits(source) }).toEqual({ source, hits: [] });
  });

  it('the tree has none', () => {
    const hits = scanTree(OUTSIDE_MODULE, handBuiltFailureHits);
    print('scan 3 (5xx answers and stream failures built outside lib/report)', OUTSIDE_MODULE.length, hits);
    expect(hits).toEqual({});
    // The helper is where they are built: the scan does see them there.
    const helper = handBuiltFailureHits(readSource('apps/api/lib/report/answers.ts'));
    print('scan 3, lib/report/answers.ts (expected there)', 1, { 'answers.ts': helper });
    expect(helper.length).toBeGreaterThanOrEqual(2);
  });
});
