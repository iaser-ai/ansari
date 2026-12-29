import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import { ROOM_ABOVE, ROOM_BELOW } from '@/components/Text';

/**
 * Arabic is not cut off on iOS (#576), nor on Android (#590) but for a text
 * that can be selected, and for a moment after one is updated in place
 * (`useRepaint`). Two rules: every text is the shared `Text` (or an
 * `Animated.Text` given the same room), and the room it adds on iOS is enough
 * for every line height the app sets.
 */
const ROOT = resolve(__dirname, '..');
// Every folder but the ones that ship no source of ours, so a new one is held to it.
const SKIPPED = [
  'node_modules',
  'dist',
  // What the end-to-end suite writes (#263).
  'dist-e2e',
  'playwright-report',
  'test-results',
  'ios',
  'android',
  'assets',
  'public',
  'scripts',
  'src',
  'tests',
  'vendor',
];
const folders = readdirSync(ROOT, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && !SKIPPED.includes(entry.name))
  .map((entry) => entry.name);
const files = folders.flatMap((dir) =>
  readdirSync(join(ROOT, dir), { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.tsx?$/.test(file) && !/\.(test|test-d|d)\.tsx?$/.test(file))
    .map((file) => join(dir, file)),
);
const parse = (source: string) => ts.createSourceFile('x.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function walk(node: ts.Node, visit: (node: ts.Node) => void) {
  visit(node);
  node.forEachChild((child) => walk(child, visit));
}

/** Texts that go round the shared one. */
function strays(source: string): string[] {
  const found: string[] = [];
  walk(parse(source), (node) => {
    if (ts.isImportDeclaration(node) && (node.moduleSpecifier as ts.StringLiteral).text === 'react-native') {
      const named = node.importClause?.namedBindings;
      if (named && ts.isNamespaceImport(named)) found.push('namespace import');
      if (named && ts.isNamedImports(named)) {
        for (const item of named.elements) if ((item.propertyName ?? item.name).text === 'Text') found.push('Text');
      }
    }
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && node.tagName.getText() === 'Animated.Text') {
      const roomy = node.attributes.properties.some((attr) => ts.isJsxSpreadAttribute(attr) && /room/i.test(attr.getText()));
      const styled = node.attributes.properties.some(
        (attr) => ts.isJsxAttribute(attr) && attr.name.getText() === 'style' && /room\.style/i.test(attr.getText()),
      );
      if (!roomy || !styled) found.push('Animated.Text');
    }
  });
  return found;
}

/** Line height over font size, for each style that states both as numbers. */
function ratios(source: string): number[] {
  const found: number[] = [];
  walk(parse(source), (node) => {
    if (!ts.isObjectLiteralExpression(node)) return;
    const value = (key: string) => {
      const prop = node.properties.find((p) => ts.isPropertyAssignment(p) && p.name.getText() === key);
      return prop && ts.isPropertyAssignment(prop) && ts.isNumericLiteral(prop.initializer) ? Number(prop.initializer.text) : null;
    };
    const size = value('fontSize');
    const line = value('lineHeight');
    if (size && line) found.push(line / size);
  });
  return found;
}

/**
 * Of the font size: the face's ascent and descent, read from its file, and how
 * far its ink reaches over "أًّ" and under "يٍ", measured with Core Text. For a
 * Latin face the ink is iOS's own Arabic face's, which it falls back to.
 */
const FACES: [file: string, inkAbove: number, inkBelow: number][] = [
  ['noto-naskh-arabic/500Medium/NotoNaskhArabic_500Medium', 1.234, 0.632],
  ['noto-naskh-arabic/600SemiBold/NotoNaskhArabic_600SemiBold', 1.247, 0.631],
  ['noto-sans-arabic/400Regular/NotoSansArabic_400Regular', 1.432, 0.694],
  ['noto-sans-arabic/500Medium/NotoSansArabic_500Medium', 1.451, 0.711],
  ['noto-sans-arabic/600SemiBold/NotoSansArabic_600SemiBold', 1.472, 0.728],
  ['noto-sans-arabic/700Bold/NotoSansArabic_700Bold', 1.497, 0.75],
  ['amiri/400Regular/Amiri_400Regular', 1.456, 0.772],
  ['inter/400Regular/Inter_400Regular', 1.274, 0.615],
  ['literata/300Light/Literata_300Light', 1.274, 0.615],
  ['literata/600SemiBold/Literata_600SemiBold', 1.328, 0.623],
];
function metrics(file: string): { ascent: number; descent: number } {
  const font = readFileSync(join(ROOT, 'node_modules/@expo-google-fonts', `${file}.ttf`));
  const table = (tag: string) => {
    for (let i = 0; i < font.readUInt16BE(4); i += 1) {
      const at = 12 + i * 16;
      if (font.toString('latin1', at, at + 4) === tag) return font.readUInt32BE(at + 8);
    }
    throw new Error(`${file} has no ${tag}`);
  };
  const em = font.readUInt16BE(table('head') + 18);
  return { ascent: font.readInt16BE(table('hhea') + 4) / em, descent: -font.readInt16BE(table('hhea') + 6) / em };
}
/** How much of the ink is still outside the box, above and below, at a line height of `line` sizes. */
function cut(line: number, [file, inkAbove, inkBelow]: (typeof FACES)[number], above: number, below: number) {
  const { ascent, descent } = metrics(file);
  // The letters stand on the face's descent at the foot of the line. React
  // Native lifts them by half of what a line has to spare; one shorter than
  // the face has nothing to spare, and loses its top.
  const lift = Math.max(0, (line - ascent - descent) / 2);
  return Math.max(inkAbove - (line - descent - lift) - above, inkBelow - (descent + lift) - below);
}

describe('Arabic on the phones', () => {
  it('every text is the shared one', () => {
    const outside = files.filter((file) => file !== join('components', 'Text.tsx'));
    expect(folders).toEqual(expect.arrayContaining(['app', 'components', 'hooks', 'lib', 'constants']));
    expect(outside.length).toBeGreaterThan(100);
    expect(
      outside.flatMap((file) => strays(readFileSync(join(ROOT, file), 'utf8')).map((what) => `${relative('.', file)}: ${what}`)),
    ).toEqual([]);
  });

  it('the scan sees a text that goes round it', () => {
    expect(strays("import { View, Text } from 'react-native';")).toEqual(['Text']);
    expect(strays("import { Text as T } from 'react-native';")).toEqual(['Text']);
    expect(strays("import * as RN from 'react-native';")).toEqual(['namespace import']);
    expect(strays('<Animated.Text style={a}>x</Animated.Text>')).toEqual(['Animated.Text']);
    expect(strays('<Animated.Text {...room} style={a}>x</Animated.Text>')).toEqual(['Animated.Text']);
    expect(strays('<Animated.Text {...room} style={[a, room.style]}>x</Animated.Text>')).toEqual([]);
    expect(strays("import { TextInput, type TextStyle } from 'react-native'; import { Text } from '@/components/Text';")).toEqual([]);
  });

  /**
   * A clip close around a text cuts what its room lets out. These files clip and
   * draw texts, and were looked at on iOS (#576). Look at a new one there, with
   * Arabic at the largest text size, before adding it.
   */
  it('no file clips and draws a text but the ones looked at', () => {
    const both = (source: string) => /overflow:[^,\n]*'hidden'/.test(source) && /<(?:Animated\.)?Text\b/.test(source);
    expect(files.filter((file) => both(readFileSync(join(ROOT, file), 'utf8'))).sort()).toEqual([
      'app/index.tsx',
      'components/ErrorFallback.tsx',
      'components/FootnoteGroup.tsx',
      'components/Sidebar.tsx',
      'components/SwipeToReveal.tsx',
    ]);
    expect(both("<Text>a</Text> const s = { overflow: 'hidden' }")).toBe(true);
    expect(both("<TextInput /> const s = { overflow: 'hidden' }")).toBe(false);
    expect(both("<Text>a</Text> const s = { overflow: 'visible' }")).toBe(false);
  });

  const lines = files.flatMap((file) => ratios(readFileSync(join(ROOT, file), 'utf8')));

  it.each(FACES)('%s is whole at every line height the app sets', (...face) => {
    expect(lines.length).toBeGreaterThan(40);
    // 1.15 is the tightest the room is promised for (`components/Text.tsx`).
    for (const line of [1.15, ...lines]) expect(cut(line, face, ROOM_ABOVE, ROOM_BELOW), `line height ${line}`).toBeLessThanOrEqual(0);
    // And without the room the sign-in title's line height cuts it.
    expect(cut(30 / 23, face, 0, 0)).toBeGreaterThan(0);
  });
});
