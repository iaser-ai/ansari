// Scan 12 (#588): reads the routes the end-to-end tests' stand-in answers and the
// routes the services serve, from their source. Nothing is imported or run.
//
// A route is written `METHOD /path`, with `[]` for a path parameter. Every reader
// throws on code in a shape it does not know: a route it cannot read must turn the
// scan red, never drop out of it.
import { readdirSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { REPO_ROOT, requiredText } from './scan';

export const STAND_IN = 'apps/frontend/e2e/servers/backend.ts';
export const API_ROUTES_DIR = 'apps/api/src/app/api';
export const AUTH_SOURCES = {
  /** `AUTH_ROUTE`, and where the library's router and the account router are mounted. */
  app: 'apps/auth/src/app.ts',
  /** `USED_AUTH_PATHS`: the library's paths that our clients call. Every other one but `/get-session` is refused. */
  used: 'packages/auth/src/index.ts',
  /** `INVENTORY`: the methods of every path the library routes. That test holds it to the installed library. */
  inventory: 'packages/auth/tests/config/routes.test.ts',
  /** `ACCOUNT_PATH` and its router: apps/auth's own routes that the app calls. */
  account: 'apps/auth/src/routes/account.ts',
} as const;

export const SERVICES = ['api', 'auth'] as const;
export type Service = (typeof SERVICES)[number];
export type Routes = Record<Service, string[]>;
export type SourceText = { path: string; text: string };

const HTTP_METHODS = ['GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'DELETE', 'PATCH'];

const parseSource = ({ path: file, text }: SourceText) => ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);

function unreadable(node: ts.Node, why: string): never {
  const file = node.getSourceFile();
  const line = file.getLineAndCharacterOfPosition(node.getStart()).line + 1;
  throw new Error(`${file.fileName}:${line}: the route scan cannot read this (${why}): ${node.getText().slice(0, 120)}`);
}

/** Every node under `root` that `is` accepts, in source order. */
function findAll<T extends ts.Node>(root: ts.Node, is: (node: ts.Node) => node is T): T[] {
  const found: T[] = [];
  const visit = (node: ts.Node): void => {
    if (is(node)) found.push(node);
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(root, visit);
  return found;
}

const isString = ts.isStringLiteralLike;

// ── The stand-in ──

/** The uses of a variable: its name, where it is not a property's name or its own declaration. */
const usesOf = (root: ts.Node, name: string): ts.Identifier[] =>
  findAll(root, ts.isIdentifier).filter((node) => {
    const { parent } = node;
    if (node.text !== name) return false;
    return !((ts.isBindingElement(parent) || ts.isPropertyAccessExpression(parent) || ts.isPropertyAssignment(parent) || ts.isVariableDeclaration(parent)) && parent.name === node);
  });

/** The string that `use` is compared with in `use === '…'`. */
function comparedWith(use: ts.Identifier): string | undefined {
  const { parent } = use;
  if (!ts.isBinaryExpression(parent) || parent.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken) return undefined;
  const other = parent.left === use ? parent.right : parent.left;
  return isString(other) ? other.text : undefined;
}

/** Whether `use` is tested against a text, in `===`, `!==`, a `switch`, a list or one of its own methods. As a value (`one.id === id`) it is not. */
function picksOut(use: ts.Identifier): boolean {
  const { parent } = use;
  if (ts.isBinaryExpression(parent)) return isString(parent.left === use ? parent.right : parent.left);
  if (ts.isCallExpression(parent)) {
    return ts.isPropertyAccessExpression(parent.expression) && (ts.isArrayLiteralExpression(parent.expression.expression) || ts.isRegularExpressionLiteral(parent.expression.expression));
  }
  return ts.isSwitchStatement(parent) || ts.isPropertyAccessExpression(parent);
}

/** `this.refused.push(route)` and `this.unexpected.push(`${route} …`)` only note the request. */
function isNote(use: ts.Identifier): boolean {
  const call = ts.findAncestor(use, ts.isCallExpression);
  return call !== undefined && /^this\.(refused|unexpected)\.push$/.test(call.expression.getText());
}

function isReturnNull(statement: ts.Statement | undefined): boolean {
  return statement !== undefined && ts.isReturnStatement(statement) && statement.expression?.kind === ts.SyntaxKind.NullKeyword;
}

/** `^(\w+) /literal/path/([^/]+)(/one|/other)?$`, its slashes unescaped. */
const PARAMETER_PATTERN = /^\^\(\\w\+\) ((?:\/[\w-]+)+)\/\(\[\^\/\]\+\)\(((?:\/[\w-]+)(?:\|\/[\w-]+)*)\)\?\$$/;

/**
 * The routes with a parameter: `const [, method, id, part = ''] = /…/.exec(route) ?? []`,
 * then `` const wanted = `${method} ${part}` `` held to a list of what is answered.
 */
function parameterRoutes(handler: ts.ArrowFunction, regex: ts.RegularExpressionLiteral): string[] {
  const shape = PARAMETER_PATTERN.exec(regex.text.slice(1, -1).replaceAll('\\/', '/'));
  if (!regex.text.endsWith('/') || !shape) unreadable(regex, 'not `^(\\w+) /path/([^/]+)(/part|/part)?$`');
  const [, prefix, parts] = shape;

  const declaration = ts.findAncestor(regex, ts.isVariableDeclaration);
  const taken = /^\[, (\w+), (\w+), (\w+) = ''\]$/.exec(declaration?.name.getText() ?? '');
  if (!taken) return unreadable(regex, "its match is not taken as `[, method, id, part = '']`");
  const method = taken[1]!;
  const id = taken[2]!;
  const part = taken[3]!;

  const wanted = findAll(handler, ts.isVariableDeclaration).find(({ initializer }) => initializer?.getText() === `\`\${${method}} \${${part}}\``);
  if (!wanted) return unreadable(regex, `no variable is \`\${${method}} \${${part}}\``);
  for (const use of [...usesOf(handler, method), ...usesOf(handler, part)]) {
    if (ts.findAncestor(use, ts.isVariableDeclaration) !== wanted) unreadable(use.parent, 'the method or the part is used on its own');
  }

  for (const use of usesOf(handler, id)) {
    if (picksOut(use)) unreadable(use.parent, 'the parameter is held to a text of its own: write that route as a literal');
  }

  const answered: string[] = [];
  let guards = 0;
  for (const use of usesOf(handler, wanted.name.getText())) {
    const compared = comparedWith(use);
    if (compared !== undefined) {
      answered.push(compared);
      continue;
    }
    // `if (!['GET ', …].includes(wanted)) return null;`
    const call = use.parent;
    const list = ts.isCallExpression(call) && ts.isPropertyAccessExpression(call.expression) && call.expression.name.text === 'includes' ? call.expression.expression : undefined;
    const guard = call.parent.parent;
    if (
      !list ||
      !ts.isArrayLiteralExpression(list) ||
      !ts.isPrefixUnaryExpression(call.parent) ||
      call.parent.operator !== ts.SyntaxKind.ExclamationToken ||
      !ts.isIfStatement(guard) ||
      guard.expression !== call.parent ||
      !isReturnNull(guard.thenStatement)
    ) {
      return unreadable(call, 'not `=== "…"`, nor `if (![…].includes(…)) return null`');
    }
    for (const element of list.elements) answered.push(isString(element) ? element.text : unreadable(element, 'not a string'));
    guards++;
  }
  if (guards !== 1) unreadable(wanted, `${guards} lists of what is answered, not one`);

  return answered.map((text) => {
    const [, verb, rest = ''] = /^([A-Z]+) (.*)$/.exec(text) ?? [];
    if (!verb || (rest !== '' && !parts!.split('|').includes(rest))) unreadable(wanted, `\`${text}\` is nothing the pattern matches`);
    return `${verb} ${prefix}/[]${rest}`;
  });
}

/** What one service's handler answers. Every use of its `route` has to be one of the forms below. */
function handlerRoutes(handler: ts.ArrowFunction): string[] {
  const name = handler.parameters[0]?.name.getText();
  if (!name || !ts.isBlock(handler.body)) return unreadable(handler, 'not `(route, …) => { … }`');
  const literals: string[] = [];
  const withParameter: string[] = [];
  let patterns = 0;
  for (const use of usesOf(handler.body, name)) {
    const { parent } = use;
    const compared = comparedWith(use);
    if (compared !== undefined) literals.push(compared);
    else if (ts.isSwitchStatement(parent)) {
      for (const clause of parent.caseBlock.clauses) {
        literals.push(ts.isCaseClause(clause) && isString(clause.expression) ? clause.expression.text : unreadable(clause, 'not `case "…"`'));
      }
    } else if (ts.isCallExpression(parent) && ts.isPropertyAccessExpression(parent.expression) && parent.expression.name.text === 'exec' && ts.isRegularExpressionLiteral(parent.expression.expression)) {
      withParameter.push(...parameterRoutes(handler, parent.expression.expression));
      patterns++;
    } else if (!isNote(use)) unreadable(parent, 'an unknown use of the route');
  }
  for (const literal of literals) {
    if (!/^[A-Z]+ (\/[\w.-]+)+$/.test(literal)) unreadable(handler, `\`${literal}\` is not \`METHOD /path\``);
  }
  // With no pattern and its guard, whatever matched nothing above has to end in `return null`, the 501.
  if (patterns === 0 && !isReturnNull(handler.body.statements.at(-1))) unreadable(handler, 'it does not end in `return null`');
  return [...new Set([...literals, ...withParameter])].sort();
}

/** The routes the stand-in answers: one `RequestListener` per service, each only `void this.serve(…, 'api', …, handler)`. */
export function standInRoutes(source: SourceText): Routes {
  const file = parseSource(source);
  const found: Partial<Routes> = {};
  for (const listener of findAll(file, ts.isPropertyDeclaration).filter(({ type }) => type?.getText() === 'RequestListener')) {
    const body = listener.initializer && ts.isArrowFunction(listener.initializer) ? listener.initializer.body : undefined;
    const call = body && ts.isVoidExpression(body) && ts.isCallExpression(body.expression) ? body.expression : undefined;
    const handler = call?.arguments[4];
    if (call?.expression.getText() !== 'this.serve' || !handler || !ts.isArrowFunction(handler)) return unreadable(listener, 'not `void this.serve(…, handler)`');
    const label = call.arguments[2]!;
    const service = SERVICES.find((one) => isString(label) && label.text === one);
    if (!service || found[service]) return unreadable(label, 'an unknown service, or one answered twice');
    found[service] = handlerRoutes(handler);
  }
  const { api, auth } = found;
  if (!api || !auth) throw new Error(`${source.path}: the route scan finds no listener for ${SERVICES.filter((one) => !found[one]).join(' and ')}`);
  return { api, auth };
}

// ── apps/api: Next's route files ──

const ROUTE_FILE = /(^|\/)route\.[jt]sx?$/;

/** `[name]`, one segment. A catch-all (`[...name]`, `[[...name]]`) is none, and fails the scan. */
const PARAMETER_FOLDER = /^\[[^.[\]]+\]$/;

/** The URL path of a route file, or null for one Next does not serve (in a `_private` folder). */
function urlPath(file: string): string | null {
  const folders = path.posix.relative(path.posix.dirname(API_ROUTES_DIR), path.posix.dirname(file)).split('/');
  if (folders.some((folder) => folder.startsWith('_'))) return null;
  const unknown = folders.find((folder) => folder.startsWith('[') && !PARAMETER_FOLDER.test(folder));
  if (unknown) throw new Error(`${file}: the route scan cannot read this folder (not \`[name]\`): ${unknown}`);
  return folders
    .filter((folder) => !/^\(.*\)$/.test(folder))
    .map((folder) => `/${PARAMETER_FOLDER.test(folder) ? '[]' : decodeURIComponent(folder)}`)
    .join('');
}

/** The HTTP methods a route file exports. */
function exportedMethods(source: SourceText): string[] {
  const names: string[] = [];
  for (const statement of parseSource(source).statements) {
    if (ts.isExportDeclaration(statement)) {
      if (statement.isTypeOnly) continue;
      if (!statement.exportClause || !ts.isNamedExports(statement.exportClause)) unreadable(statement, 'an export of unnamed things');
      names.push(...statement.exportClause.elements.filter((one) => !one.isTypeOnly).map((one) => one.name.text));
    } else if (ts.canHaveModifiers(statement) && ts.getModifiers(statement)?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword)) {
      if (ts.isVariableStatement(statement)) {
        for (const { name } of statement.declarationList.declarations) names.push(ts.isIdentifier(name) ? name.text : unreadable(name, 'an export by destructuring'));
      } else if (ts.isFunctionDeclaration(statement) && statement.name && !statement.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.DefaultKeyword)) names.push(statement.name.text);
    }
  }
  return names.filter((name) => HTTP_METHODS.includes(name));
}

export function nextRoutes(files: readonly SourceText[]): string[] {
  return files
    .flatMap((file) => {
      const url = urlPath(file.path);
      if (url === null) return [];
      const methods = exportedMethods(file);
      if (methods.length === 0) throw new Error(`${file.path}: the route scan finds no exported HTTP method`);
      return methods.map((method) => `${method} ${url}`);
    })
    .sort();
}

/** The route files as they are on disk, committed or not. */
export function apiRouteFiles(): SourceText[] {
  return readdirSync(path.join(REPO_ROOT, API_ROUTES_DIR), { recursive: true, encoding: 'utf8' })
    .map((file) => `${API_ROUTES_DIR}/${file.replaceAll('\\', '/')}`)
    .filter((file) => ROUTE_FILE.test(file))
    .sort()
    .map((file) => ({ path: file, text: requiredText(file) }));
}

// ── apps/auth: the library's routes that our clients call, and the account routes ──

/** The value of a top-level `const`. */
function constant(source: SourceText, name: string): ts.Expression {
  for (const statement of parseSource(source).statements) {
    if (!ts.isVariableStatement(statement)) continue;
    const found = statement.declarationList.declarations.find((one) => one.name.getText() === name)?.initializer;
    if (found) return found;
  }
  throw new Error(`${source.path}: the route scan finds no constant ${name}`);
}

const stringOf = (node: ts.Expression): string => (isString(node) ? node.text : unreadable(node, 'not a string'));

/** Fails unless apps/auth mounts `path` with `app.<method>(path, …)`: a route of an unmounted router is not served. */
function requireMount(source: SourceText, method: 'all' | 'use', name: string): void {
  const mounted = findAll(parseSource(source), ts.isCallExpression).some(
    ({ expression, arguments: [first] }) => expression.getText() === `app.${method}` && first?.getText() === name
  );
  if (!mounted) throw new Error(`${source.path}: the route scan finds no \`app.${method}(${name}, …)\``);
}

export function authRoutes(sources: Record<keyof typeof AUTH_SOURCES, string>): string[] {
  const source = (key: keyof typeof AUTH_SOURCES): SourceText => ({ path: AUTH_SOURCES[key], text: sources[key] });

  requireMount(source('app'), 'all', 'AUTH_ROUTE');
  requireMount(source('app'), 'use', 'ACCOUNT_PATH');
  const route = constant(source('app'), 'AUTH_ROUTE');
  const mount = /^((?:\/[\w-]+)+)\{\/\*path\}$/.exec(stringOf(route))?.[1] ?? unreadable(route, 'not `/path{/*path}`');

  const inventory = constant(source('inventory'), 'INVENTORY');
  if (!ts.isObjectLiteralExpression(inventory)) return unreadable(inventory, 'not an object');
  const methods = new Map(
    inventory.properties.map((entry) =>
      ts.isPropertyAssignment(entry) && isString(entry.name) ? [entry.name.text, stringOf(entry.initializer).split(',')] : unreadable(entry, 'not `"/path": "METHOD"`')
    )
  );
  const used = constant(source('used'), 'USED_AUTH_PATHS');
  if (!ts.isArrayLiteralExpression(used)) return unreadable(used, 'not an array');
  const library = used.elements.flatMap((element) => {
    const found = methods.get(stringOf(element)) ?? unreadable(element, `not in INVENTORY of ${AUTH_SOURCES.inventory}`);
    return found.map((method) => `${method} ${mount}${stringOf(element)}`);
  });

  const accountPath = stringOf(constant(source('account'), 'ACCOUNT_PATH'));
  const account = findAll(parseSource(source('account')), ts.isCallExpression).flatMap(({ expression, arguments: [first] }) => {
    if (!ts.isPropertyAccessExpression(expression) || expression.expression.getText() !== 'router') return [];
    const method = expression.name.text.toUpperCase();
    if (!HTTP_METHODS.includes(method)) return expression.name.text === 'use' ? [] : unreadable(expression, 'not a method of one verb');
    return [`${method} ${accountPath}${stringOf(first ?? unreadable(expression, 'no path')).replace(/^\/$/, '')}`];
  });
  if (library.length === 0 || account.length === 0) throw new Error(`the route scan finds ${library.length} library and ${account.length} account routes of apps/auth`);
  // A path can have two handlers in turn: a guard, then the endpoint.
  return [...new Set([...library, ...account])].sort();
}

// ── The comparison ──

/**
 * Each route the stand-in answers that its service does not serve. Exact: a
 * literal segment is not excused by a parameter in its place, or the stand-in
 * could keep `/threads/export` after it is gone, because `/threads/[id]` is there.
 */
export function standInRouteProblems(standIn: Routes, served: Routes): string[] {
  return SERVICES.flatMap((service) => {
    if (standIn[service].length === 0) return [`the stand-in answers no route of apps/${service}: the scan compared nothing`];
    if (served[service].length === 0) return [`apps/${service} serves no route: the scan compared nothing`];
    return standIn[service]
      .filter((route) => !served[service].includes(route))
      .map((route) => {
        const url = route.slice(route.indexOf(' '));
        const others = served[service].filter((one) => one.endsWith(url) && one.indexOf(' ') === one.length - url.length);
        return `the stand-in answers \`${route}\`, which apps/${service} does not serve${others.length > 0 ? ` (it serves ${others.join(', ')})` : ''}`;
      });
  });
}
