/**
 * The web's Arabic interface faces (#499): Noto Sans Arabic and Noto Naskh
 * Arabic, subsetted to the Arabic script as WOFF2 in `public/fonts/`. Run by
 * hand when a face changes (`pnpm build:fonts`); the outputs are committed,
 * like the other faces in `public/fonts/`.
 *
 *   node scripts/build-web-fonts.mjs          write public/fonts/<face>.woff2
 *   node scripts/build-web-fonts.mjs --check  regenerate in memory and compare;
 *                                             exit 1 when a committed file is stale
 *
 * The browser fetches these only while the interface is right-to-left, and
 * only for Arabic glyphs: `hooks/useAppFonts.web.ts` registers them under the
 * Latin faces' own family names with `ARABIC_UNICODE_RANGE` (below). Latin
 * text keeps Inter and Literata.
 *
 * (The Latin faces and Amiri in `public/fonts/` were subsetted before this
 * script existed; it covers the Arabic interface faces only.)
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
 * The Arabic script and what Arabic text needs around it: Arabic, Arabic
 * Supplement, Extended-B and -A, the presentation forms, and the
 * zero-width joiners and directional marks. Kept in step with
 * `ARABIC_UNICODE_RANGE` in `hooks/useAppFonts.web.ts` (a test compares them).
 */
export const ARABIC_RANGES = [
  [0x0600, 0x06ff],
  [0x0750, 0x077f],
  [0x0870, 0x089f],
  [0x08a0, 0x08ff],
  [0xfb50, 0xfdff],
  [0xfe70, 0xfeff],
  [0x200c, 0x200f],
];

/** The faces: the served name and the package TTF it is cut from. */
export const FACES = [
  ['NotoSansArabic_400Regular', '@expo-google-fonts/noto-sans-arabic/400Regular/NotoSansArabic_400Regular.ttf'],
  ['NotoSansArabic_500Medium', '@expo-google-fonts/noto-sans-arabic/500Medium/NotoSansArabic_500Medium.ttf'],
  ['NotoSansArabic_600SemiBold', '@expo-google-fonts/noto-sans-arabic/600SemiBold/NotoSansArabic_600SemiBold.ttf'],
  ['NotoSansArabic_700Bold', '@expo-google-fonts/noto-sans-arabic/700Bold/NotoSansArabic_700Bold.ttf'],
  ['NotoNaskhArabic_500Medium', '@expo-google-fonts/noto-naskh-arabic/500Medium/NotoNaskhArabic_500Medium.ttf'],
  ['NotoNaskhArabic_600SemiBold', '@expo-google-fonts/noto-naskh-arabic/600SemiBold/NotoNaskhArabic_600SemiBold.ttf'],
];

function arabicText() {
  let text = '';
  for (const [from, to] of ARABIC_RANGES) for (let cp = from; cp <= to; cp++) text += String.fromCodePoint(cp);
  return text;
}

/** One face, subsetted to the Arabic ranges, as WOFF2 bytes. */
export async function buildFace(source) {
  return subsetFont(readFileSync(require.resolve(source)), arabicText(), { targetFormat: 'woff2' });
}

async function main(argv) {
  const check = argv.includes('--check');
  let stale = 0;
  for (const [name, source] of FACES) {
    const built = await buildFace(source);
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
