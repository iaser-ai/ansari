/**
 * The catalogue scan's engine (#499): finds user-facing English that is
 * still a literal in code instead of a key in `locales/en/*.json`.
 *
 * It walks the TypeScript AST of one source text and reports, by rule:
 *
 * - `jsx-text`: JSX text with a letter in it;
 * - `prop`: a string or template literal given to one of `TEXT_PROPS`, as a
 *   JSX attribute or an object property (through `?:`, `??`, `||`, `&&`,
 *   parentheses and template parts, but never into a call: `t('key')` is the
 *   way out);
 * - `notice`: the text arguments of the real notice APIs: `toast(...)` and
 *   `toast.<kind>(...)` (the message, `detail` and `action.label`),
 *   `showNotice`, `confirmDestructive`, `confirmAction`, `announce`, and
 *   `Alert.alert` (title, message and each button's `text`); an
 *   `Alert.alert` with no buttons array is a hit of its own, since the
 *   system then draws an English "OK";
 * - `error`: a literal message (the first argument) given to a user-facing
 *   error class, by `new <Class>(...)` or by `super(...)` inside that class;
 * - `sentence`: any other string or template literal shaped like prose:
 *   mostly words, at least two, that ends in `.`, `?` or `!` or starts with
 *   a capital. This is wider than the plan's "module-level constant" (it
 *   also catches a local `const title = cond ? 'A b' : 'C d'`, a `return`
 *   or a `setError('…')`). Import paths, type positions and `t('…')`
 *   arguments are skipped.
 *
 * - `fragment`: a sentence assembled in code from pieces, with no letters of
 *   its own to catch: a template made only of substitutions and
 *   punctuation (`${title}. ${venue}.`) in a text position (a `TEXT_PROPS`
 *   value or a JSX child), or JSX children joined by a punctuation-only
 *   separator (`{venue} · {month}`). Whitespace alone (`{' '}`) is not a
 *   separator here. The fix is one catalogue entry with placeholders.
 *
 * A literal counts only when it has two letters in a row (`\p{L}`, marks
 * allowed between them), so separators like `' · '`, colours like `#5F5A54`
 * and pure numbers never hit.
 *
 * KNOWN LIMIT: a non-sentence string in a plain constant that is shown later
 * (a single word kept in a map, `{ hadith: 'Hadith' }`) is not caught. The
 * scan cannot know that a map's values reach the screen; reviewers check
 * those by eye.
 */
import ts from "typescript";

export type Rule = "jsx-text" | "prop" | "notice" | "error" | "sentence" | "fragment";

export type Hit = { file: string; line: number; rule: Rule; text: string };

export type ScanResult = { hits: Hit[]; nodes: number };

/** Props and object keys whose string value is shown or spoken. */
export const TEXT_PROPS = new Set([
  "accessibilityLabel",
  "accessibilityHint",
  "placeholder",
  "label",
  "title",
  "subtitle",
  "documentTitle",
  "barTitle",
  "content",
  "aria-label",
]);

/** Error classes whose `message` reaches the reader. */
export const USER_FACING_ERRORS = new Set([
  "AuthError",
  "AccountSessionEndedError",
  "AccountDeleteNotSentError",
]);

/** Two letters in a row: real text, never a colour like `#5F5A54` or a lone glyph. */
const LETTER = /\p{L}\p{M}*\p{L}/u;

function propName(name: ts.PropertyName | ts.JsxAttributeName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) return name.text;
  if (ts.isJsxNamespacedName(name)) return `${name.namespace.text}:${name.name.text}`;
  return undefined;
}

type Literal = ts.StringLiteral | ts.NoSubstitutionTemplateLiteral | ts.TemplateExpression;

/** A literal's text; a template's substitutions read as `…`. */
function literalText(node: Literal): string {
  if (!ts.isTemplateExpression(node)) return node.text;
  return [node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join("…");
}

/** Whether a literal holds text: two letters in a row, outside its substitutions. */
function hasText(node: Literal): boolean {
  return LETTER.test(literalText(node).replace(/…/g, " "));
}

/** The literals an expression may evaluate to, short of calling anything. */
function literalsOf(node: ts.Node | undefined): Literal[] {
  if (!node) return [];
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return hasText(node) ? [node] : [];
  }
  if (ts.isTemplateExpression(node)) {
    const inner = node.templateSpans.flatMap((span) => literalsOf(span.expression));
    return [...(hasText(node) ? [node] : []), ...inner];
  }
  if (ts.isParenthesizedExpression(node) || ts.isJsxExpression(node)) {
    return literalsOf(node.expression);
  }
  if (ts.isConditionalExpression(node)) {
    return [...literalsOf(node.whenTrue), ...literalsOf(node.whenFalse)];
  }
  if (ts.isBinaryExpression(node)) {
    const op = node.operatorToken.kind;
    if (
      op === ts.SyntaxKind.QuestionQuestionToken ||
      op === ts.SyntaxKind.BarBarToken ||
      op === ts.SyntaxKind.AmpersandAmpersandToken ||
      op === ts.SyntaxKind.PlusToken
    ) {
      return [...literalsOf(node.left), ...literalsOf(node.right)];
    }
  }
  if (ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) return literalsOf(node.expression);
  return [];
}

/** A separator with something other than whitespace in it, and no letters. */
function isPunctuationJoin(text: string): boolean {
  return /\S/.test(text) && !/\p{L}/u.test(text);
}

/** Templates an expression may evaluate to that are only substitutions and punctuation. */
function fragmentTemplatesOf(node: ts.Node | undefined): ts.TemplateExpression[] {
  if (!node) return [];
  if (ts.isTemplateExpression(node)) {
    const statics = [node.head.text, ...node.templateSpans.map((span) => span.literal.text)];
    return node.templateSpans.length >= 2 && isPunctuationJoin(statics.join("")) ? [node] : [];
  }
  if (ts.isParenthesizedExpression(node) || ts.isJsxExpression(node)) {
    return fragmentTemplatesOf(node.expression);
  }
  if (ts.isConditionalExpression(node)) {
    return [...fragmentTemplatesOf(node.whenTrue), ...fragmentTemplatesOf(node.whenFalse)];
  }
  if (ts.isBinaryExpression(node)) {
    return [...fragmentTemplatesOf(node.left), ...fragmentTemplatesOf(node.right)];
  }
  return [];
}

/** A JSX child that is a value, not a literal and not an element. */
function isValueChild(node: ts.JsxChild): boolean {
  if (!ts.isJsxExpression(node) || !node.expression) return false;
  const e = node.expression;
  return !ts.isStringLiteralLike(e) && !ts.isJsxElement(e) && !ts.isJsxSelfClosingElement(e);
}

/** The text of a JSX child that only joins its neighbours, if it is one. */
function joinText(node: ts.JsxChild): string | undefined {
  if (ts.isJsxText(node)) return node.text;
  if (ts.isJsxExpression(node) && node.expression && ts.isStringLiteralLike(node.expression)) {
    return node.expression.text;
  }
  return undefined;
}

/** `{a} · {b}`: two values joined by punctuation, as the separators in order. */
function joinedChildren(children: ts.NodeArray<ts.JsxChild>): ts.JsxChild[] {
  const kids = children.filter((c) => !(ts.isJsxText(c) && c.containsOnlyTriviaWhiteSpaces));
  const out: ts.JsxChild[] = [];
  for (let i = 1; i + 1 < kids.length; i++) {
    const join = joinText(kids[i]);
    if (
      join !== undefined &&
      isPunctuationJoin(join) &&
      isValueChild(kids[i - 1]) &&
      isValueChild(kids[i + 1])
    ) {
      out.push(kids[i]);
    }
  }
  return out;
}

function objectLiterals(node: ts.Node | undefined, keys: string[][]): Literal[] {
  if (!node || !ts.isObjectLiteralExpression(node)) return [];
  const out: Literal[] = [];
  for (const prop of node.properties) {
    if (!ts.isPropertyAssignment(prop)) continue;
    const name = propName(prop.name);
    for (const path of keys) {
      if (path[0] !== name) continue;
      out.push(
        ...(path.length === 1
          ? literalsOf(prop.initializer)
          : objectLiterals(prop.initializer, [path.slice(1)]))
      );
    }
  }
  return out;
}

/** `Alert.alert(...)`: React Native's system dialog. */
function isAlertCall(call: ts.CallExpression): boolean {
  const callee = call.expression;
  return (
    ts.isPropertyAccessExpression(callee) &&
    ts.isIdentifier(callee.expression) &&
    callee.expression.text === "Alert" &&
    callee.name.text === "alert"
  );
}

/**
 * An `Alert.alert` with no buttons array: the system draws its own "OK",
 * in English whatever the interface language (#499, stage 2 finding 4).
 * Every alert passes its buttons, each labelled through `t()`.
 */
export const DEFAULT_ALERT_BUTTON = "Alert.alert without buttons: the system's English OK";

/** The notice APIs' text arguments, or undefined when the call is not one. */
function noticeLiterals(call: ts.CallExpression): Literal[] | undefined {
  const callee = call.expression;
  const args = call.arguments;
  const isToast =
    (ts.isIdentifier(callee) && callee.text === "toast") ||
    (ts.isPropertyAccessExpression(callee) &&
      ts.isIdentifier(callee.expression) &&
      callee.expression.text === "toast");
  if (isToast) {
    return [...literalsOf(args[0]), ...objectLiterals(args[1], [["detail"], ["action", "label"]])];
  }
  if (isAlertCall(call)) {
    const buttons = args[2];
    const labels =
      buttons && ts.isArrayLiteralExpression(buttons)
        ? buttons.elements.flatMap((b) => objectLiterals(b, [["text"]]))
        : [];
    return [...args.slice(0, 2).flatMap((a) => literalsOf(a)), ...labels];
  }
  if (!ts.isIdentifier(callee)) return undefined;
  if (callee.text === "showNotice") return args.slice(0, 2).flatMap((a) => literalsOf(a));
  if (callee.text === "confirmDestructive" || callee.text === "confirmAction")
    return args.slice(0, 3).flatMap((a) => literalsOf(a));
  if (callee.text === "announce") return literalsOf(args[0]);
  return undefined;
}

/** A word of prose: letters, with an apostrophe or hyphen inside, and trailing punctuation. */
const WORD = /^["“(]?\p{L}[\p{L}\p{M}'’-]*[,.;:!?"”)]*$/u;

function isSentence(text: string): boolean {
  const words = text.trim().split(/\s+/);
  const prose = words.filter((w) => WORD.test(w)).length;
  // Mostly prose words: an SVG path or a CSS value never is.
  if (prose < 2 || prose < words.length / 2) return false;
  return /[.?!]$/.test(text.trim()) || /^\p{Lu}/u.test(words[0] ?? "");
}

/**
 * Import paths, type positions, `t('key')` arguments and style values
 * (a `style` prop, `StyleSheet.create`) are never shown text.
 */
function inTypeOrModulePosition(node: ts.Node): boolean {
  for (let n: ts.Node | undefined = node.parent; n; n = n.parent) {
    if (ts.isImportDeclaration(n) || ts.isExportDeclaration(n) || ts.isTypeNode(n)) return true;
    if (ts.isCallExpression(n)) {
      const callee = n.expression;
      if (ts.isIdentifier(callee) && callee.text === "t") return true;
      if (ts.isPropertyAccessExpression(callee) && callee.getText() === "StyleSheet.create")
        return true;
    }
    if (ts.isJsxAttribute(n) && propName(n.name) === "style") return true;
    if (ts.isStatement(n)) return false;
  }
  return false;
}

function enclosingClassName(node: ts.Node): string | undefined {
  for (let n: ts.Node | undefined = node.parent; n; n = n.parent) {
    if (ts.isClassDeclaration(n) || ts.isClassExpression(n)) return n.name?.text;
  }
  return undefined;
}

export function scanSource(file: string, source: string): ScanResult {
  const kind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, kind);
  const hits: Hit[] = [];
  // Literals a specific rule reported: the sentence rule skips them.
  const claimed = new Set<ts.Node>();
  let nodes = 0;
  const lineOf = (node: ts.Node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  const report = (rule: Rule, literals: Literal[]) => {
    for (const literal of literals) {
      if (claimed.has(literal)) continue;
      claimed.add(literal);
      hits.push({ file, line: lineOf(literal), rule, text: literalText(literal).trim() });
    }
  };

  const fragment = (node: ts.Node, text: string) =>
    hits.push({ file, line: lineOf(node), rule: "fragment", text });

  const visit = (node: ts.Node) => {
    nodes++;
    if (ts.isJsxElement(node) || ts.isJsxFragment(node)) {
      for (const join of joinedChildren(node.children)) {
        fragment(join, `…${(joinText(join) ?? "").replace(/\s+/g, " ")}…`);
      }
    }
    if (ts.isJsxText(node)) {
      if (LETTER.test(node.text)) {
        hits.push({
          file,
          line: lineOf(node),
          rule: "jsx-text",
          text: node.text.replace(/\s+/g, " ").trim(),
        });
      }
    } else if (
      ts.isJsxExpression(node) &&
      node.parent &&
      (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent))
    ) {
      report("jsx-text", literalsOf(node.expression));
      for (const tpl of fragmentTemplatesOf(node.expression)) fragment(tpl, literalText(tpl));
    } else if (ts.isJsxAttribute(node) || ts.isPropertyAssignment(node)) {
      const name = propName(node.name);
      if (name && TEXT_PROPS.has(name)) {
        report("prop", literalsOf(node.initializer));
        for (const tpl of fragmentTemplatesOf(node.initializer)) fragment(tpl, literalText(tpl));
      }
    } else if (ts.isCallExpression(node)) {
      const literals = noticeLiterals(node);
      if (literals) report("notice", literals);
      if (
        isAlertCall(node) &&
        !(node.arguments[2] && ts.isArrayLiteralExpression(node.arguments[2]))
      ) {
        hits.push({ file, line: lineOf(node), rule: "notice", text: DEFAULT_ALERT_BUTTON });
      }
      if (node.expression.kind === ts.SyntaxKind.SuperKeyword) {
        const cls = enclosingClassName(node);
        if (cls && USER_FACING_ERRORS.has(cls)) report("error", literalsOf(node.arguments[0]));
      }
    } else if (ts.isNewExpression(node)) {
      if (ts.isIdentifier(node.expression) && USER_FACING_ERRORS.has(node.expression.text)) {
        report("error", literalsOf(node.arguments?.[0]));
      }
    } else if (
      (ts.isStringLiteral(node) ||
        ts.isNoSubstitutionTemplateLiteral(node) ||
        ts.isTemplateExpression(node)) &&
      !claimed.has(node) &&
      isSentence(literalText(node)) &&
      !inTypeOrModulePosition(node)
    ) {
      report("sentence", [node]);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { hits, nodes };
}
