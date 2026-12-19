/**
 * The web's interface faces for other scripts (#499): Noto Sans Arabic and
 * Noto Naskh Arabic (Arabic, Urdu) and Noto Sans Tamil, each subsetted to its
 * script as WOFF2 in `public/fonts/`. Run by
 * hand when a face changes (`pnpm build:fonts`); the outputs are committed,
 * like the other faces in `public/fonts/`.
 *
 *   node scripts/build-web-fonts.mjs          write public/fonts/<face>.woff2
 *   node scripts/build-web-fonts.mjs --check  regenerate in memory and compare;
 *                                             exit 1 when a committed file is stale
 *
 * The browser fetches these only while the interface needs them (Arabic's
 * while it is right to left, Tamil's while it is Tamil), and only for that
 * script's glyphs: `hooks/useAppFonts.web.ts` registers them under the Latin
 * faces' own family names with the script's `unicode-range` (`RANGES`,
 * below). Latin text keeps Inter and Literata.
 *
 * (The Latin faces and Amiri in `public/fonts/` were subsetted before this
 * script existed; it covers the interface faces of other scripts only.)
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import subsetFont from 'subset-font';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = resolve(HERE, '..');
const OUT = join(APP, 'public', 'fonts');
const require = createRequire(join(APP, 'package.json'));

/**
 * Each script's ranges, kept in step with the `unicode-range` of its type in
 * `hooks/useAppFonts.web.ts` (a test compares them).
 *
 * - Arabic, and what Arabic and Urdu text needs around it: Arabic, Arabic
 *   Supplement, Extended-B and -A, the presentation forms, and the
 *   zero-width joiners and directional marks.
 * - Tamil, and the zero-width non-joiner and joiner.
 */
export const RANGES = {
  arabic: [
    [0x0600, 0x06ff],
    [0x0750, 0x077f],
    [0x0870, 0x089f],
    [0x08a0, 0x08ff],
    [0xfb50, 0xfdff],
    [0xfe70, 0xfeff],
    [0x200c, 0x200f],
  ],
  tamil: [
    [0x0b80, 0x0bff],
    [0x200c, 0x200d],
  ],
};

/** The faces: the served name, the package TTF it is cut from, and its script. */
export const FACES = [
  ['NotoSansArabic_400Regular', '@expo-google-fonts/noto-sans-arabic/400Regular/NotoSansArabic_400Regular.ttf', 'arabic'],
  ['NotoSansArabic_500Medium', '@expo-google-fonts/noto-sans-arabic/500Medium/NotoSansArabic_500Medium.ttf', 'arabic'],
  ['NotoSansArabic_600SemiBold', '@expo-google-fonts/noto-sans-arabic/600SemiBold/NotoSansArabic_600SemiBold.ttf', 'arabic'],
  ['NotoSansArabic_700Bold', '@expo-google-fonts/noto-sans-arabic/700Bold/NotoSansArabic_700Bold.ttf', 'arabic'],
  ['NotoNaskhArabic_500Medium', '@expo-google-fonts/noto-naskh-arabic/500Medium/NotoNaskhArabic_500Medium.ttf', 'arabic'],
  ['NotoNaskhArabic_600SemiBold', '@expo-google-fonts/noto-naskh-arabic/600SemiBold/NotoNaskhArabic_600SemiBold.ttf', 'arabic'],
  ['NotoSansTamil_400Regular', '@expo-google-fonts/noto-sans-tamil/400Regular/NotoSansTamil_400Regular.ttf', 'tamil'],
  ['NotoSansTamil_500Medium', '@expo-google-fonts/noto-sans-tamil/500Medium/NotoSansTamil_500Medium.ttf', 'tamil'],
  ['NotoSansTamil_600SemiBold', '@expo-google-fonts/noto-sans-tamil/600SemiBold/NotoSansTamil_600SemiBold.ttf', 'tamil'],
  ['NotoSansTamil_700Bold', '@expo-google-fonts/noto-sans-tamil/700Bold/NotoSansTamil_700Bold.ttf', 'tamil'],
];

function scriptText(script) {
  let text = '';
  for (const [from, to] of RANGES[script]) for (let cp = from; cp <= to; cp++) text += String.fromCodePoint(cp);
  return text;
}

/** One face, subsetted to its script's ranges, as WOFF2 bytes. */
export async function buildFace(source, script) {
  return subsetFont(readFileSync(require.resolve(source)), scriptText(script), { targetFormat: 'woff2' });
}

async function main(argv) {
  const check = argv.includes('--check');
  let stale = 0;
  for (const [name, source, script] of FACES) {
    const built = await buildFace(source, script);
    const path = join(OUT, `${name}.woff2`);
    if (check) {
      let committed = null;
      try {
        committed = readFileSync(path);
      } catch {
        // missing: stale
      }
      const same = committed !== null && Buffer.compare(committed, built) === 0;
      if (!same) stale++;
      console.log(`${same ? 'current' : 'STALE  '} public/fonts/${name}.woff2 (${built.length} bytes)`);
    } else {
      writeFileSync(path, built);
      console.log(`wrote public/fonts/${name}.woff2 (${built.length} bytes)`);
    }
  }
  if (check) console.log(`${FACES.length} faces checked, ${stale} stale`);
  return stale ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
