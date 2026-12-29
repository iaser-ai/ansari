import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * No Ansari server sees the interface language (#499). The choice is saved
 * on the device only: not with the account, not in `/v2/preferences`, and
 * the model is not told it. Google is told it, as the `locale` of its own
 * sign-in button on the web (`google.web.tsx`), so its words match the
 * interface.
 *
 * This scan is a tripwire, not a proof: it matches by NAME (the endpoint's
 * path, and the property names below in what is sent), so a value sent
 * under another name, or built where it does not look, passes it. It
 * catches the plain way of doing it by accident.
 *
 * Every non-test `.ts`/`.tsx` under `app`, `components`, `hooks`, `lib` and
 * `constants` is parsed. A hit is:
 *
 *   - any string or template literal naming `/preferences` (the
 *     account's preferences endpoint);
 *   - a property named `language`, `lang`, `locale`, `lng` or
 *     `interfaceLanguage` in an object literal that is sent: the argument
 *     of `JSON.stringify`, the value of a `body` property, or an argument
 *     of a request call (`fetch`, `customFetch`, `apiFetch`, `request`,
 *     `post`, `put`, `patch`).
 *
 * Not hits: comments, and the same names anywhere else (Google's button
 * takes `locale` for its own words, `google.web.tsx`; that is not a
 * request Ansari makes).
 */

const ROOT = resolve(__dirname, '..');
const DIRS = ['app', 'components', 'hooks', 'lib', 'constants'];
const NAMES = new Set(['language', 'lang', 'locale', 'lng', 'interfaceLanguage']);
const REQUEST_CALLS = new Set(['fetch', 'customFetch', 'apiFetch', 'request', 'post', 'put', 'patch']);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : sourceFiles(path);
    if (!/\.tsx?$/.test(name) || /\.(test|test-d)\.tsx?$/.test(name) || name.endsWith('.d.ts')) return [];
    return [path];
  });
}

function calleeName(call: ts.CallExpression): string | null {
  const callee = call.expression;
  if (ts.isIdentifier(callee)) return callee.text;
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
  return null;
}

function isStringify(call: ts.CallExpression): boolean {
  const callee = call.expression;
  return (
    ts.isPropertyAccessExpression(callee) &&
    ts.isIdentifier(callee.expression) &&
    callee.expression.text === 'JSON' &&
    callee.name.text === 'stringify'
  );
}

function propertyName(property: ts.ObjectLiteralElementLike): string | null {
  if (ts.isShorthandPropertyAssignment(property)) return property.name.text;
  if (ts.isPropertyAssignment(property) || ts.isMethodDeclaration(property)) {
    const name = property.name;
    if (ts.isIdentifier(name) || ts.isStringLiteral(name)) return name.text;
  }
  return null;
}

/** The hits in one file's source, as `line: text`. */
export function languageSyncHits(fileName: string, source: string): string[] {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const hits: string[] = [];
  const hit = (node: ts.Node, what: string) => {
    const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
    hits.push(`${line}: ${what}`);
  };

  /** Every object literal sent: walk into it for the names. */
  const sent = (node: ts.Node | undefined) => {
    if (!node) return;
    const walk = (inner: ts.Node) => {
      if (ts.isObjectLiteralExpression(inner)) {
        for (const property of inner.properties) {
          const name = propertyName(property);
          if (name !== null && NAMES.has(name)) hit(property, `sends ${name}`);
        }
      }
      ts.forEachChild(inner, walk);
    };
    walk(node);
  };

  const visit = (node: ts.Node) => {
    if ((ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) && /\/preferences\b/.test(node.text)) {
      hit(node, 'names /preferences');
    }
    if (ts.isCallExpression(node)) {
      const name = calleeName(node);
      if (isStringify(node) || (name !== null && REQUEST_CALLS.has(name))) for (const argument of node.arguments) sent(argument);
    }
    if (ts.isPropertyAssignment(node) && propertyName(node) === 'body') sent(node.initializer);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return [...new Set(hits)];
}

describe('no server sees the interface language (#499)', () => {
  it('nothing in the app sends it, and nothing calls /preferences', () => {
    const files = DIRS.flatMap((dir) => sourceFiles(join(ROOT, dir)));
    const hits = files.flatMap((path) =>
      languageSyncHits(path, readFileSync(path, 'utf8')).map((hit) => `${relative(ROOT, path)}:${hit}`),
    );
    expect(hits).toEqual([]);
    // Not vacuous: the request code was read.
    expect(files.map((path) => relative(ROOT, path))).toEqual(expect.arrayContaining(['lib/api/chat-stream.ts']));
    expect(files.length).toBeGreaterThan(150);
  });

  it.each([
    ["fetch(`${base}/v2/preferences`, { method: 'PUT' });", '1: names /preferences'],
    ["const url = '/v2/preferences';", '1: names /preferences'],
    ['JSON.stringify({ question, language: i18n.language });', '1: sends language'],
    ["customFetch('/v2/threads', { method: 'POST', body: JSON.stringify({ locale }) });", '1: sends locale'],
    ["post('/v2/users', { lang: 'ar' });", '1: sends lang'],
    ["const init = { body: { interfaceLanguage: 'ar' } };", '1: sends interfaceLanguage'],
  ])('FAILS a planted line: %s', (line, expected) => {
    expect(languageSyncHits('planted.ts', line)).toEqual([expected]);
  });

  it.each([
    "id.renderButton(element, { locale: i18n.language });",
    "// fetch('/v2/preferences') is never called",
    "const { language } = useLanguage();",
    "JSON.stringify({ question, threadId });",
    "i18n.changeLanguage(code);",
  ])('passes a near miss: %s', (line) => {
    expect(languageSyncHits('near.ts', line)).toEqual([]);
  });
});
