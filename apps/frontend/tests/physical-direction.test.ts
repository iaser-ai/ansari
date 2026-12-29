import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

import { EXEMPTIONS, type Exemption } from "./physical-direction.allow";

/**
 * The physical-direction scan (#499): the interface is laid out by the
 * reading direction (start / end), never by the screen's left and right,
 * so a right-to-left language mirrors it with no hand-written flips.
 *
 * Every non-test `.ts`/`.tsx` under `app`, `components`, `hooks`, `lib` and
 * `constants` is parsed, and every object-literal property is checked. A hit
 * is:
 *
 * - a key `marginLeft`/`Right`, `paddingLeft`/`Right`,
 *   `borderLeft`/`Right` (alone or with `Width`, `Color`, `Style`), or a
 *   physical corner `border{Top,Bottom}{Left,Right}Radius`;
 * - a key `left` or `right` (a position);
 * - `textAlign: 'left' | 'right'` (use `textStart`/`textEnd` from
 *   `constants/text-align.ts`).
 *
 * Not hits: comments, type members, `'left'` as a value anywhere but
 * `textAlign`, and a symmetric hit area: the object given to `hitSlop` or
 * `pressRetentionOffset` (as a JSX attribute, a `.hitSlop(…)` call, or a
 * constant named `…SLOP`) whose `left` and `right` are the same. Such an
 * area is the same on both sides; a one-sided one is flagged.
 *
 * A second rule, `animated`, guards a trap of the logical names themselves.
 * On the web an animated style (the object a `useAnimatedStyle` worklet
 * returns) is written to the element by Reanimated without
 * react-native-web's renaming, so `paddingStart`, `start` or
 * `borderTopStartRadius` there are not CSS properties and are silently
 * dropped. Animated styles use CSS's own names (`paddingInlineStart`,
 * `insetInlineStart`, `borderStartStartRadius`). On native, Reanimated's style
 * builder passes those names through unchanged
 * (`hooks/animated-logical.test.ts`) and Fabric resolves them by direction.
 * No exemption applies to this rule.
 *
 * A third, `corner`: `border{Top,Bottom}{Start,End}Radius` anywhere. Use
 * `border{Start,End}{Start,End}Radius`. On native the first family outranks
 * the second regardless of order (`CascadedRectangleCorners::resolve`), so a
 * static `borderTopStartRadius` under an animated `borderStartStartRadius`
 * would hold the corner still. One family everywhere keeps "later wins".
 */

type Hit = { file: string; line: number; text: string; rule?: "animated" | "corner" };

const ROOT = resolve(__dirname, "..");
const DIRS = ["app", "components", "hooks", "lib", "constants"];
const NOT_SHIPPED = /\.(test|spec)\.tsx?$|\.test-d\.ts$|\.d\.ts$/;

const PHYSICAL_KEY =
  /^(?:(?:margin|padding)(?:Left|Right)|border(?:Left|Right)(?:Width|Color|Style)?|border(?:Top|Bottom)(?:Left|Right)Radius|left|right)$/;
const HIT_AREA_PROPS = new Set(["hitSlop", "pressRetentionOffset"]);
/** Logical names only react-native-web's own style path renames. */
const OUTRANKING_CORNER = /^border(?:Top|Bottom)(?:Start|End)Radius$/;
const RN_ONLY_LOGICAL_KEY =
  /^(?:start|end|(?:margin|padding)(?:Start|End)|border(?:Start|End)(?:Width|Color|Style)?|border(?:Top|Bottom)(?:Start|End)Radius)$/;

/** Whether this node is inside a function given to `useAnimatedStyle`. */
function inAnimatedStyle(node: ts.Node): boolean {
  for (let up = node.parent; up; up = up.parent) {
    if (
      (ts.isArrowFunction(up) || ts.isFunctionExpression(up)) &&
      ts.isCallExpression(up.parent) &&
      up.parent.expression.getText() === "useAnimatedStyle"
    ) {
      return true;
    }
  }
  return false;
}

function keyName(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) return name.text;
  return undefined;
}

/** Whether this object literal is a hit area rather than a style. */
function isHitArea(node: ts.ObjectLiteralExpression): boolean {
  const parent = node.parent;
  if (ts.isJsxExpression(parent) && ts.isJsxAttribute(parent.parent)) {
    return HIT_AREA_PROPS.has(parent.parent.name.getText());
  }
  if (ts.isCallExpression(parent) && ts.isPropertyAccessExpression(parent.expression)) {
    return parent.expression.name.text === "hitSlop";
  }
  let up: ts.Node = parent;
  while (ts.isAsExpression(up) || ts.isParenthesizedExpression(up)) up = up.parent;
  return ts.isVariableDeclaration(up) && /slop/i.test(up.name.getText());
}

function isSymmetric(node: ts.ObjectLiteralExpression): boolean {
  const side = (name: string) =>
    node.properties
      .find(
        (p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && keyName(p.name) === name
      )
      ?.initializer.getText();
  const left = side("left");
  return left !== undefined && left === side("right");
}

export function scanSource(file: string, source: string): { hits: Hit[]; nodes: number } {
  const sf = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );
  const hits: Hit[] = [];
  let nodes = 0;
  const hit = (node: ts.Node, rule?: "animated" | "corner") =>
    hits.push({
      file,
      line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
      text: node.getText(sf),
      ...(rule && { rule }),
    });

  const visit = (node: ts.Node) => {
    nodes++;
    if (ts.isObjectLiteralExpression(node) && !(isHitArea(node) && isSymmetric(node))) {
      for (const prop of node.properties) {
        if (
          (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)) &&
          PHYSICAL_KEY.test(keyName(prop.name) ?? "")
        ) {
          hit(prop);
        } else if (
          ts.isPropertyAssignment(prop) &&
          keyName(prop.name) === "textAlign" &&
          ts.isStringLiteralLike(prop.initializer) &&
          /^(left|right)$/.test(prop.initializer.text)
        ) {
          hit(prop);
        } else if (
          (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)) &&
          OUTRANKING_CORNER.test(keyName(prop.name) ?? "")
        ) {
          hit(prop, "corner");
        } else if (
          (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)) &&
          RN_ONLY_LOGICAL_KEY.test(keyName(prop.name) ?? "") &&
          inAnimatedStyle(prop)
        ) {
          hit(prop, "animated");
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { hits, nodes };
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

function matches(exemption: Exemption, hit: Hit): boolean {
  return (
    hit.rule === undefined &&
    exemption.file === hit.file &&
    (exemption.text === undefined || exemption.text === hit.text)
  );
}

describe("the scan rules, on planted sources", () => {
  const hits = (source: string, file = "planted.tsx") =>
    scanSource(file, source).hits.map((h) => h.text);

  it("flags a physical padding, margin, border and position", () => {
    expect(
      hits(`const s = StyleSheet.create({ a: {
        paddingLeft: 4, marginRight: 2, borderLeftWidth: 1, borderRightColor: c,
        left: 0, right: 8,
      } });`)
    ).toEqual([
      "paddingLeft: 4",
      "marginRight: 2",
      "borderLeftWidth: 1",
      "borderRightColor: c",
      "left: 0",
      "right: 8",
    ]);
  });

  it("flags a physical corner and a physical textAlign", () => {
    expect(
      hits(
        "const a = { borderTopLeftRadius: r, borderBottomRightRadius: r, textAlign: 'right' };",
        "planted.ts"
      )
    ).toEqual(["borderTopLeftRadius: r", "borderBottomRightRadius: r", "textAlign: 'right'"]);
  });

  it("flags an inline style and a shorthand", () => {
    expect(
      hits("const A = ({ left }) => <View style={[s.a, { left }, { top: 1, right: 2 }]} />;")
    ).toEqual(["left", "right: 2"]);
  });

  it("does not flag the logical near-misses", () => {
    expect(
      hits(`const s = StyleSheet.create({ a: {
        paddingStart: 4, marginEnd: 2, borderStartWidth: 1, start: 0, end: 8,
        borderStartStartRadius: r, paddingInlineStart: 3, insetInlineEnd: 1,
        textAlign: textEnd, paddingHorizontal: 6,
      } });`)
    ).toEqual([]);
  });

  it("does not flag left in a comment, a type, or as a non-style value", () => {
    expect(
      hits(`
        // Pinned to the left: the rail is there.
        /* right: 4 */
        type Edge = { left: number; right?: number };
        const side = 'left';
        const A = () => <Feather name="chevron-left" accessibilityHint={t('k')} />;
        const B = { side: 'right', align: 'left' };
      `)
    ).toEqual([]);
  });

  it("lets a symmetric hit area through and flags a one-sided one", () => {
    expect(
      hits(`
        const A = () => <Pressable hitSlop={{ top: 4, bottom: 4, left: 4, right: 4 }} />;
        const B = () => <Pressable pressRetentionOffset={{ top: 9, left: 10, right: 10 }} />;
        const SLOP = { top: 4, left: 4, right: 4 } as const;
        const p = Gesture.Pan().hitSlop({ left: 0, width: 24 });
        const C = () => <Pressable hitSlop={{ left: 8, right: 0 }} />;
      `)
    ).toEqual(["left: 0", "left: 8", "right: 0"]);
  });

  it("flags a name only react-native-web renames, in an animated style", () => {
    const found = scanSource(
      "planted.ts",
      `const a = useAnimatedStyle(() => ({ paddingStart: x.get(), borderTopStartRadius: r }));
       const b = useAnimatedStyle(() => { return { start: x.get() }; });`
    ).hits;
    expect(found.map((h) => [h.rule, h.text])).toEqual([
      ["animated", "paddingStart: x.get()"],
      ["corner", "borderTopStartRadius: r"],
      ["animated", "start: x.get()"],
    ]);
  });

  it("flags the corner family that outranks the other on native, static or animated", () => {
    const found = scanSource(
      "planted.ts",
      "const a = { borderTopStartRadius: 9, borderBottomEndRadius: 9, borderStartStartRadius: 9 };"
    ).hits;
    expect(found.map((h) => [h.rule, h.text])).toEqual([
      ["corner", "borderTopStartRadius: 9"],
      ["corner", "borderBottomEndRadius: 9"],
    ]);
  });

  it("does not flag CSS's logical names in an animated style, or RN's outside one", () => {
    expect(
      hits(`const a = useAnimatedStyle(() => ({
        paddingInlineStart: x.get(), insetInlineEnd: 2, borderStartStartRadius: r,
      }));
      const s = StyleSheet.create({ b: { paddingStart: 4, start: 0 } });`)
    ).toEqual([]);
  });

  it("does not let a symmetric style through: only hit areas are exempt", () => {
    expect(hits("const a = { position: 'absolute', left: 0, right: 0 };", "planted.ts")).toEqual([
      "left: 0",
      "right: 0",
    ]);
  });
});

describe("the shipped app", () => {
  const files = DIRS.flatMap((dir) => walk(join(ROOT, dir)))
    .filter((path) => /\.tsx?$/.test(path) && !NOT_SHIPPED.test(path))
    .map((path) => relative(ROOT, path));
  const sources = new Map(files.map((file) => [file, readFileSync(join(ROOT, file), "utf8")]));

  let nodes = 0;
  const all: Hit[] = [];
  for (const [file, source] of sources) {
    const result = scanSource(file, source);
    nodes += result.nodes;
    all.push(...result.hits);
  }
  const used = new Set<Exemption>();
  const open = all.filter((hit) => {
    const exemption = EXEMPTIONS.find((e) => matches(e, hit));
    if (exemption) used.add(exemption);
    return !exemption;
  });

  it("lays the interface out by start and end", () => {
    console.info(
      `physical-direction: ${files.length} files scanned, ${nodes} nodes checked, ` +
        `${all.length - open.length} hits exempted by ${used.size} of ${EXEMPTIONS.length} exemptions, ${open.length} open`
    );
    // A scan that read nothing would pass: it must have read the app.
    expect(files.length).toBeGreaterThan(150);
    expect(files).toContain("components/Sidebar.tsx");
    expect(open.map((h) => `${h.file}:${h.line} ${h.text}`)).toEqual([]);
  });

  it("catches a physical style planted in a real file", () => {
    const source = sources.get("components/Sidebar.tsx") ?? "";
    expect(source).toContain("paddingStart: 8,");
    const planted = source.replace("paddingStart: 8,", "paddingLeft: 8,");
    const before = scanSource("components/Sidebar.tsx", source).hits.length;
    const after = scanSource("components/Sidebar.tsx", planted).hits;
    expect(after).toHaveLength(before + 1);
    expect(after.map((h) => h.text)).toContain("paddingLeft: 8");
  });

  it("has no stale exemption", () => {
    expect(EXEMPTIONS.filter((e) => !used.has(e)).map((e) => `${e.file} ${e.text ?? ""}`)).toEqual(
      []
    );
  });

  it("gives each line exemption its reason at the place", () => {
    for (const e of EXEMPTIONS.filter((x) => x.text !== undefined)) {
      const hit = all.find((h) => matches(e, h));
      const lines = (sources.get(e.file) ?? "").split("\n");
      const near = hit ? lines.slice(Math.max(0, hit.line - 4), hit.line).join("\n") : "";
      expect(near, `${e.file}: ${e.text}`).toMatch(/physical-direction: \S/);
    }
  });

  it("names only files that exist", () => {
    for (const e of EXEMPTIONS) expect(files, e.file).toContain(e.file);
  });
});
