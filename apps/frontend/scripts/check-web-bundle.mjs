/**
 * Fails when the web export holds a dependency of the Sentry SDK that records
 * or measures the page (#468). metro.config.js leaves them out; an upgrade
 * that moves their files would bring them back without a word. It reads the
 * source maps on disk, so export with them. CI does, in the frontend job:
 *
 *   pnpm run build:web --source-maps external
 *   node scripts/check-web-bundle.mjs dist
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const JS = '_expo/static/js/web';
const LEFT_OUT = /(?:^|[\\/])(?:@sentry[\\/](?:replay|replay-canvas|feedback)|web-vitals[\\/]dist)[\\/]/;
const SDK = /(?:^|[\\/])@sentry[\\/]browser[\\/]/;

/** The files a map names, also when it is in sections. */
const sourcesOf = (map) => (map.sections ? map.sections.map((section) => section.map) : [map]).flatMap(({ sources }) => sources);

/** What the maps of an export name, and what is wrong with it, or null. A check that saw nothing is a problem. */
export function readBundle(dist) {
  const names = readdirSync(join(dist, JS));
  const scripts = names.filter((name) => name.endsWith('.js'));
  const maps = new Map(
    scripts
      .filter((name) => names.includes(`${name}.map`))
      .map((name) => [name, sourcesOf(JSON.parse(readFileSync(join(dist, JS, `${name}.map`), 'utf8')))]),
  );
  const sources = [...maps.values()].flat();
  const found = sources.filter((file) => LEFT_OUT.test(file));
  const seen = `${scripts.length} script(s), ${sources.length} source(s), ${sources.filter((file) => SDK.test(file)).length} of the Sentry SDK, ${found.length} that must be left out`;
  const problem = () => {
    if (scripts.length === 0) return 'there is no script to check';
    const unmapped = scripts.filter((name) => !maps.has(name));
    if (unmapped.length > 0) return `no source map for ${unmapped.join(', ')}: export with --source-maps external`;
    const empty = scripts.filter((name) => maps.get(name).length === 0);
    if (empty.length > 0) return `the source map of ${empty.join(', ')} names no file`;
    // Without this, a change in how the maps name files would pass everything.
    if (!sources.some((file) => SDK.test(file))) return 'the source maps do not name the Sentry SDK, so nothing was checked';
    return found.length > 0 ? `these must be left out (metro.config.js):\n  ${found.join('\n  ')}` : null;
  };
  return { seen, problem: problem() };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dist = process.argv[2];
  if (!dist) {
    console.error('usage: node scripts/check-web-bundle.mjs <dist>');
    process.exit(2);
  }
  const { seen, problem } = readBundle(dist);
  console.log(`check-web-bundle: ${seen}`);
  if (problem) {
    console.error(`check-web-bundle: FAILED: ${problem}`);
    process.exit(1);
  }
}
