import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { EXEMPTIONS, type Exemption } from "./i18n-literals.allow";
import { DEFAULT_ALERT_BUTTON, scanSource, type Hit } from "./i18n-literals.scan";

/**
 * The catalogue scan (#499): no user-facing English stays a literal in the
 * shipped app. Every non-test `.ts`/`.tsx` under `app`, `components`,
 * `hooks`, `lib` and `constants` is parsed; the rules are in
 * `i18n-literals.scan.ts`, the exemptions (each with its reason) in
 * `i18n-literals.allow.ts`. `src` holds only `global.css`, and `public/` is
 * the static-metadata exemption described there.
 *
 * KNOWN LIMIT: a non-sentence string in a plain constant that is shown
 * later (a single word kept in a map) is not caught. Reviewers check those.
 */

const ROOT = resolve(__dirname, "..");
const DIRS = ["app", "components", "hooks", "lib", "constants"];
const NOT_SHIPPED = /\.(test|spec)\.tsx?$|\.test-d\.ts$|\.d\.ts$/;

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

function matches(exemption: Exemption, hit: Hit): boolean {
  if (exemption.file !== hit.file) return false;
  if (exemption.rule && exemption.rule !== hit.rule) return false;
  if (exemption.text === undefined) return true;
  return typeof exemption.text === "string"
    ? exemption.text === hit.text
    : exemption.text.test(hit.text);
}

describe("the scan rules, on planted sources", () => {
  const hits = (source: string, file = "planted.tsx") => scanSource(file, source).hits;

  it("flags a JSX text node", () => {
    expect(hits("const A = () => <Text>Welcome back</Text>;")).toMatchObject([
      { rule: "jsx-text", text: "Welcome back" },
    ]);
  });

  it("flags a literal in a JSX expression child, through a ternary", () => {
    expect(
      hits("const A = ({ r }) => <Text>{r ? 'Create account' : 'Log in'}</Text>;").map(
        (h) => h.text
      )
    ).toEqual(["Create account", "Log in"]);
  });

  it("flags an accessibilityLabel literal, as a string and as a template", () => {
    expect(hits('const A = () => <Pressable accessibilityLabel="Close menu" />;')).toMatchObject([
      { rule: "prop", text: "Close menu" },
    ]);
    expect(
      hits("const A = ({ n }) => <Pressable accessibilityLabel={`Delete ${n}`} />;")
    ).toMatchObject([{ rule: "prop", text: "Delete …" }]);
  });

  it("flags a toast's message, its detail and its action label", () => {
    const found = hits(
      "toast.error('Couldn\\'t copy', { detail: 'Hold it down instead.', action: { label: 'Retry', onPress } });",
      "planted.ts"
    );
    expect(found.map((h) => [h.rule, h.text])).toEqual([
      ["notice", "Couldn't copy"],
      ["notice", "Hold it down instead."],
      ["notice", "Retry"],
    ]);
  });

  it("flags confirmDestructive's three text arguments", () => {
    const found = hits(
      "confirmDestructive('Delete it?', 'Gone for good', 'Delete', onConfirm);",
      "planted.ts"
    );
    expect(found.map((h) => [h.rule, h.text])).toEqual([
      ["notice", "Delete it?"],
      ["notice", "Gone for good"],
      ["notice", "Delete"],
    ]);
  });

  it("flags an Alert.alert's text, its button labels, and an alert with no buttons", () => {
    const found = hits(
      "Alert.alert('Heads up', 'Read this', [{ text: 'Got it', style: 'cancel' }]);\nAlert.alert(title, message);",
      "planted.ts"
    );
    expect(found.map((h) => [h.rule, h.text, h.line])).toEqual([
      ["notice", "Heads up", 1],
      ["notice", "Read this", 1],
      ["notice", "Got it", 1],
      ["notice", DEFAULT_ALERT_BUTTON, 2],
    ]);
  });

  it("does not flag an Alert.alert whose buttons come through t()", () => {
    expect(
      hits(
        "Alert.alert(title, message, [{ text: t('ok') }]);\nconfirmAction(title, message, t('restart'));",
        "planted.ts"
      )
    ).toEqual([]);
  });

  it("flags confirmAction's three text arguments", () => {
    expect(
      hits("confirmAction('Restart?', 'It will close', 'Restart');", "planted.ts").map(
        (h) => h.text
      )
    ).toEqual(["Restart?", "It will close", "Restart"]);
  });

  it("flags a user-facing error class given a literal message", () => {
    expect(hits("throw new AuthError('Nope', 400, 'sign-in');", "planted.ts")).toMatchObject([
      { rule: "error", text: "Nope" },
    ]);
    expect(
      hits(
        "class AccountSessionEndedError extends Error { constructor() { super('Gone'); } }",
        "planted.ts"
      )
    ).toMatchObject([{ rule: "error", text: "Gone" }]);
  });

  it("flags a sentence constant, at module level and inside a function", () => {
    expect(hits("const NOTE = 'Your session has ended.';", "planted.ts")).toMatchObject([
      { rule: "sentence", text: "Your session has ended." },
    ]);
    expect(hits("function f(p) { return `Sign in with ${p} later`; }", "planted.ts")).toMatchObject(
      [{ rule: "sentence", text: "Sign in with … later" }]
    );
  });

  it("reports a literal once, by its most specific rule", () => {
    expect(hits('const A = () => <Page title="Your account has been deleted." />;')).toEqual([
      { file: "planted.tsx", line: 1, rule: "prop", text: "Your account has been deleted." },
    ]);
  });

  it("does not flag a testID, a style string, a URL, a key or a colour", () => {
    expect(
      hits(`
        const DOCS_URL = 'https://docs.askansari.ai/';
        const A = () => (
          <Pressable testID="Send" style={{ fontFamily: 'Inter Medium', color: '#5F5A54' }}>
            <Text>{t('chat:askAnsari')}</Text>
            <Text label={t('auth:email')}>{' · '}</Text>
          </Pressable>
        );
      `)
    ).toEqual([]);
  });

  it("flags a sentence assembled from values and punctuation", () => {
    const found = scanSource(
      "planted.tsx",
      `const A = ({ item, month }) => (
        <Pressable accessibilityLabel={\`\${item.title}. \${item.venue}. \${month}.\`}>
          <Text>{item.venue} · {month}</Text>
          <Text>{a}{' — '}{b}</Text>
          <Text>{open ? \`\${n}/\${total}\` : null}</Text>
        </Pressable>
      );`
    ).hits;
    expect(found.map((h) => [h.rule, h.text])).toEqual([
      ["fragment", "…. …. …."],
      ["fragment", "… · …"],
      ["fragment", "… — …"],
      ["fragment", "…/…"],
    ]);
  });

  it("does not flag a fragment's near-misses", () => {
    expect(
      hits(`
        const key = \`\${id}-\${n}\`;
        const A = ({ a, b }) => (
          <Pressable testID={\`row-\${a}-\${b}\`} accessibilityLabel={t('k', { a, b })}>
            <Text>{a}{' '}{b}</Text>
            <Text>{a}</Text>
            <Text>{b}</Text>
            <Text>{t('about:featuredVenueMonth', { venue: a, month: b })}</Text>
          </Pressable>
        );
      `)
    ).toEqual([]);
  });

  it("does not flag an SVG path or an import path", () => {
    expect(
      hits(
        "import x from '@/locales/en/common.json';\nconst D = 'M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38z';",
        "planted.ts"
      )
    ).toEqual([]);
  });
});

describe("the shipped app", () => {
  const files = DIRS.flatMap((dir) => walk(join(ROOT, dir)))
    .filter((path) => /\.tsx?$/.test(path) && !NOT_SHIPPED.test(path))
    .map((path) => relative(ROOT, path));

  let nodes = 0;
  const all: Hit[] = [];
  for (const file of files) {
    const result = scanSource(file, readFileSync(join(ROOT, file), "utf8"));
    nodes += result.nodes;
    all.push(...result.hits);
  }
  const used = new Set<Exemption>();
  const open = all.filter((hit) => {
    const exemption = EXEMPTIONS.find((e) => matches(e, hit));
    if (exemption) used.add(exemption);
    return !exemption;
  });

  it("has every user-facing string in the catalogue", () => {
    console.info(
      `i18n-literals: ${files.length} files scanned, ${nodes} nodes checked, ` +
        `${all.length - open.length} hits exempted by ${used.size} of ${EXEMPTIONS.length} exemptions, ${open.length} open`
    );
    // A scan that read nothing would pass: it must have read the app.
    expect(files.length).toBeGreaterThan(150);
    expect(files).toContain("components/AuthSheet.tsx");
    expect(open.map((h) => `${h.file}:${h.line} [${h.rule}] ${h.text}`)).toEqual([]);
  });

  it("has no stale exemption", () => {
    expect(EXEMPTIONS.filter((e) => !used.has(e)).map((e) => `${e.file} ${e.text ?? ""}`)).toEqual(
      []
    );
  });

  it("names only files that exist", () => {
    for (const e of EXEMPTIONS) expect(files, e.file).toContain(e.file);
  });
});
