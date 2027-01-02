// Source scan for #648: a route reads its JSON body with `readJsonBody`
// (lib/json-body.ts). A bare `request.json()` whose error falls to the route's
// own catch answers 500 and reports the caller's mistake as a server error.
//
// Like ./reporting-scan.test.ts, the scan reads code through the TypeScript
// parser, is shown to catch planted calls and to pass near-misses before it is
// trusted on the tree, and prints its hit counts. It follows the request by
// name through `clone()` and a plain alias; it does not see a request handed
// to a helper in another file.
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { readSource, sourceFiles } from './scan';

const ROUTE_FILES = sourceFiles('apps/api/src/app/api').filter((file) => /\/route\.(?:ts|tsx|js|mjs)$/.test(file));

const OWN_GUARD = 'has a guard of its own around the call';
const FROZEN = 'frozen legacy contract: its answer to a malformed body stays as it is';

/** The files that may call `request.json()`, once each, and why. */
const ALLOWED: Record<string, string> = {
  'apps/api/src/app/api/v1/chat/completions/route.ts': OWN_GUARD,
  'apps/api/src/app/api/v2/chat/complete/route.ts': OWN_GUARD,
  'apps/api/src/app/api/v2/terms/acceptance/route.ts': OWN_GUARD,
  'apps/api/src/app/api/v2/threads/route.ts': OWN_GUARD,
  'apps/api/src/app/api/v2/users/login/route.ts': FROZEN,
  'apps/api/src/app/api/v2/users/register/route.ts': FROZEN,
  'apps/api/src/app/api/v2/users/refresh_token/route.ts': FROZEN,
  'apps/api/src/app/api/v2/request_password_reset/route.ts': FROZEN,
  'apps/api/src/app/api/v2/reset_password/route.ts': FROZEN,
};

/** The name a call ends in: `a.json()` and `a['json']()` are both `json`. */
function calledName(call: ts.CallExpression): { name: string; on: ts.Expression } | null {
  const callee = call.expression;
  if (ts.isPropertyAccessExpression(callee)) return { name: callee.name.text, on: callee.expression };
  if (ts.isElementAccessExpression(callee) && ts.isStringLiteralLike(callee.argumentExpression)) {
    return { name: callee.argumentExpression.text, on: callee.expression };
  }
  return null;
}

/** Every `.json()` called on the incoming request: a name typed `…Request`, or called `request` or `req`. */
export function bareJsonHits(source: string): string[] {
  const file = ts.createSourceFile('scan.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const requests = new Set(['request', 'req']);
  const hits: string[] = [];

  const isRequest = (node: ts.Expression): boolean => {
    if (ts.isIdentifier(node)) return requests.has(node.text);
    if (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) || ts.isAsExpression(node)) {
      return isRequest(node.expression);
    }
    if (!ts.isCallExpression(node)) return false;
    const called = calledName(node);
    return called?.name === 'clone' && isRequest(called.on);
  };

  const visit = (node: ts.Node): void => {
    if (ts.isParameter(node) && ts.isIdentifier(node.name) && /Request$/.test(node.type?.getText(file) ?? '')) {
      requests.add(node.name.text);
    }
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && isRequest(node.initializer)) {
      requests.add(node.name.text);
    }
    if (ts.isCallExpression(node)) {
      const called = calledName(node);
      if (called?.name === 'json' && isRequest(called.on)) {
        hits.push(`${file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1}: ${node.getText(file)}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return hits;
}

/** What is wrong with `files`: a call in a file not allowed one, a second call, or an entry no file needs. */
function problems(files: Record<string, string>): string[] {
  const found: string[] = [];
  for (const [file, source] of Object.entries(files)) {
    const hits = bareJsonHits(source);
    const allowed = file in ALLOWED ? 1 : 0;
    if (hits.length > allowed) found.push(`${file}: ${hits.join('; ')}`);
    if (hits.length < allowed) found.push(`${file}: allowed a call it does not make`);
  }
  for (const file of Object.keys(ALLOWED)) if (!(file in files)) found.push(`${file}: allowed, but not a route file`);
  return found;
}

describe('a route reads its JSON body with readJsonBody', () => {
  it('the scan catches planted calls', () => {
    const bad = [
      'async function POST(request: NextRequest) { const body = await request.json(); }',
      'async function POST(incoming: NextRequest) { return incoming.json(); }',
      'async function POST(r: Request) { const body = await r.clone().json(); }',
      'async function POST(request) { const copy = request.clone(); await copy.json(); }',
      "async function POST(req) { await req['json'](); }",
      'async function POST(request: NextRequest) { await (request as Request).json().catch(() => null); }',
    ];
    for (const source of bad) expect({ source, hits: bareJsonHits(source).length }).toEqual({ source, hits: 1 });
  });

  it('the scan passes near-misses', () => {
    const good = [
      'async function POST(request: NextRequest) { const read = await readJsonBody(request, PLACES.x); }',
      '// const body = await request.json();',
      "const text = 'await request.json()';",
      'const response = await fetch(url); const body = await response.json();',
      'return NextResponse.json({ request });',
      'async function POST(request: NextRequest) { return request.headers.get("json"); }',
      'async function POST(request: NextRequest) { return await request.text(); }',
    ];
    for (const source of good) expect({ source, hits: bareJsonHits(source) }).toEqual({ source, hits: [] });
  });

  const tree = () => Object.fromEntries(ROUTE_FILES.map((file) => [file, readSource(file)]));

  it('the tree has none but the allowed calls', () => {
    const files = tree();
    const calls = ROUTE_FILES.reduce((sum, file) => sum + bareJsonHits(files[file]!).length, 0);
    const readers = ROUTE_FILES.filter((file) => files[file]!.includes('readJsonBody(')).length;
    const wrong = problems(files);
    console.info(
      `json-body scan: ${ROUTE_FILES.length} route files, ${calls} request.json() calls, ` +
        `${Object.keys(ALLOWED).length} allowed, ${wrong.length} problems; ${readers} files use readJsonBody`
    );
    expect(wrong).toEqual([]);
    expect(calls).toBe(Object.keys(ALLOWED).length);
    expect(ROUTE_FILES.length).toBeGreaterThanOrEqual(24);
    expect(readers).toBeGreaterThanOrEqual(7);
  });

  it('a call planted in the tree fails, a second one in an allowed file too, and an entry no longer needed', () => {
    const call = '\nasync function planted(request: NextRequest) { return request.json(); }\n';
    const plain = 'apps/api/src/app/api/v2/feedback/route.ts';
    const allowed = 'apps/api/src/app/api/v2/users/login/route.ts';
    const files = tree();
    expect(problems({ ...files, [plain]: files[plain] + call })).toEqual([expect.stringContaining(plain)]);
    expect(problems({ ...files, [allowed]: files[allowed] + call })).toEqual([expect.stringContaining(allowed)]);
    expect(problems({ ...files, [allowed]: '' })).toEqual([`${allowed}: allowed a call it does not make`]);
  });
});
