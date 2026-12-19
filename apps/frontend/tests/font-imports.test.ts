import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { fontsFor } from '@/constants/colors';

/**
 * Font packages are imported one face at a time (#509 review).
 *
 * An `@expo-google-fonts/<family>` package's index `require`s EVERY weight
 * of the family, and Metro puts every file a module requires into the
 * binary, whether or not the app registers it. Importing six Arabic faces
 * from the two package indexes put 13 TTFs (2,548,904 bytes) into the APK.
 * So app code imports `@expo-google-fonts/<family>/<weight>` (one TTF) or
 * `…/useFonts` (none), never the bare package.
 *
 * The scan reads the import specifiers of every non-test source under
 * `app`, `components`, `hooks`, `lib` and `constants`. It also reports the
 * TTF bytes those imports put into a native binary.
 *
 * And since this changes what every English build ships: every font role
 * (`constants/colors.ts`, Latin and right-to-left maps) and every face named
 * by literal in the app is registered by `hooks/useAppFonts.ts`, and every
 * registered face is used by one of them, so a role can never name a face
 * that is no longer in the binary.
 */

const ROOT = resolve(__dirname, '..');
const DIRS = ['app', 'components', 'hooks', 'lib', 'constants'];
const requireFromApp = createRequire(join(ROOT, 'package.json'));

function sources(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : sources(path);
    if (!/\.tsx?$/.test(name) || /\.(test|test-d)\.tsx?$/.test(name) || name.endsWith('.d.ts')) return [];
    return [path];
  });
}

/** Every `@expo-google-fonts/…` specifier in a source text (import, export … from, require, import()). */
export function fontSpecifiers(text: string): string[] {
  return [...text.matchAll(/(?:from\s*|require\(\s*|import\(\s*)['"](@expo-google-fonts\/[^'"]+)['"]/g)].map((m) => m[1]);
}

/** Why a specifier is not allowed, or null: one face folder or `useFonts`, nothing else. */
export function badSpecifier(specifier: string): string | null {
  const parts = specifier.split('/');
  if (parts.length !== 3) return `${specifier}: import one face (\`${specifier}/<weight>\`), never the package index`;
  if (parts[2] === 'useFonts') return null;
  if (!/^\d00[A-Za-z]+(_Italic)?$/.test(parts[2])) return `${specifier}: not a face folder`;
  return null;
}

const found = DIRS.flatMap((dir) => sources(join(ROOT, dir))).flatMap((file) =>
  fontSpecifiers(readFileSync(file, 'utf8')).map((specifier) => ({ file: relative(ROOT, file), specifier })),
);

describe('font imports', () => {
  it('app code imports font packages one face at a time', () => {
    expect(found.map(({ file, specifier }) => badSpecifier(specifier) && `${file}: ${badSpecifier(specifier)}`).filter(Boolean)).toEqual([]);
    // Not vacuous: the native face list was read.
    expect(found.length).toBeGreaterThanOrEqual(17);
  });

  it('each face folder requires exactly one TTF; the total is reported', () => {
    let bytes = 0;
    const faces = new Set<string>();
    for (const { specifier } of found) {
      if (specifier.endsWith('/useFonts')) continue;
      const index = requireFromApp.resolve(specifier);
      const ttfs = [...readFileSync(index, 'utf8').matchAll(/require\('\.\/([^']+\.ttf)'\)/g)].map((m) => m[1]);
      expect(ttfs, specifier).toHaveLength(1);
      if (!faces.has(specifier)) bytes += statSync(join(dirname(index), ttfs[0])).size;
      faces.add(specifier);
    }
    // eslint-disable-next-line no-console -- the reported number
    console.info(`font-imports: ${faces.size} faces, ${bytes} TTF bytes in a native binary`);
    expect(faces.size).toBe(17);
  });

  it('FAILS on the package index, a deep file and a stray folder; passes a face and useFonts', () => {
    const planted = [
      "import { Inter_400Regular } from '@expo-google-fonts/inter';",
      "const x = require('@expo-google-fonts/amiri');",
      "import f from '@expo-google-fonts/inter/400Regular/Inter_400Regular.ttf';",
      "export { Inter_400Regular } from '@expo-google-fonts/inter/metadata';",
      "import { Inter_400Regular } from '@expo-google-fonts/inter/400Regular';",
      "import { useFonts } from '@expo-google-fonts/inter/useFonts';",
    ].join('\n');
    const specifiers = fontSpecifiers(planted);
    expect(specifiers).toHaveLength(6);
    expect(specifiers.map((s) => badSpecifier(s) !== null)).toEqual([true, true, true, true, false, false]);
  });
});

const FONTS_HOOK = readFileSync(join(ROOT, 'hooks', 'useAppFonts.ts'), 'utf8');

/** The faces `useAppFonts` imports (and so registers), by name. */
export function importedFaces(source: string): string[] {
  return [...source.matchAll(/import \{ (\w+) \} from '@expo-google-fonts\/[^/']+\/\d00[A-Za-z_]*';/g)].map((m) => m[1]);
}

/** Face names written as string literals in app code (outside the role map). */
const FACE_LITERAL = /'((?:Inter|Literata|Amiri|NotoSansArabic|NotoNaskhArabic)_\d00[A-Za-z_]*)'/g;

describe('every font role has a registered face (native)', () => {
  it('each role of both maps, and each face named in app code, is imported; each import is used', () => {
    const registered = new Set(importedFaces(FONTS_HOOK));
    // `mono` is the platform's own face (Menlo, monospace, a CSS stack); every other role names a packaged face.
    const roles = [...Object.entries(fontsFor(false)), ...Object.entries(fontsFor(true))].filter(([role]) => role !== 'mono');
    const literals = DIRS.flatMap((dir) => sources(join(ROOT, dir)))
      .filter((file) => !file.endsWith(join('constants', 'colors.ts')))
      .flatMap((file) => [...readFileSync(file, 'utf8').matchAll(FACE_LITERAL)].map((m) => [relative(ROOT, file), m[1]] as const));
    expect(roles.filter(([, face]) => !registered.has(face))).toEqual([]);
    expect(literals.filter(([, face]) => !registered.has(face))).toEqual([]);
    const used = new Set([...roles.map(([, face]) => face), ...literals.map(([, face]) => face)]);
    expect([...registered].filter((face) => !used.has(face))).toEqual([]);
    // The list, for the reader: 11 Latin and Amiri faces, 6 Arabic interface faces.
    expect([...registered].sort()).toEqual([
      'Amiri_400Regular',
      'Inter_400Regular',
      'Inter_500Medium',
      'Inter_600SemiBold',
      'Inter_700Bold',
      'Literata_300Light',
      'Literata_300Light_Italic',
      'Literata_400Regular',
      'Literata_500Medium',
      'Literata_500Medium_Italic',
      'Literata_600SemiBold',
      'NotoNaskhArabic_500Medium',
      'NotoNaskhArabic_600SemiBold',
      'NotoSansArabic_400Regular',
      'NotoSansArabic_500Medium',
      'NotoSansArabic_600SemiBold',
      'NotoSansArabic_700Bold',
    ]);
  });

  it('FAILS when a role names a face that is not imported (near miss: one that is)', () => {
    const registered = new Set(importedFaces("import { Inter_400Regular } from '@expo-google-fonts/inter/400Regular';"));
    expect(registered.has('Inter_400Regular')).toBe(true);
    expect(registered.has('Inter_500Medium')).toBe(false);
  });
});
