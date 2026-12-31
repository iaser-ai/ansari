import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The session layer knows no screen (#535). The gate in front of a question
 * follows the session (`onSignedInChange`), so nothing under `lib/auth/` may
 * reach it, directly or through another file: that is one import from a cycle.
 */
const ROOT = path.join(__dirname, '..');
const GATE = 'lib/askGate.ts';
/** One file has several forms, by platform, and each of them ships. */
const ENDINGS = ['', '.web', '.native', '.ios', '.android'].flatMap((platform) => [`${platform}.ts`, `${platform}.tsx`]);

const onDisk = {
  exists: (file: string) => existsSync(path.join(ROOT, file)),
  read: (file: string) => readFileSync(path.join(ROOT, file), 'utf8'),
};
type Files = typeof onDisk;

/** What a file loads from this app: `from`, a bare import, `import()` and `require()`. */
function named(source: string): string[] {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  return [...code.matchAll(/(?:\bfrom|\bimport|\bimport\(|\brequire\()\s*['"]((?:@\/|\.)[^'"]+)['"]/g)].map((m) => m[1]!);
}

function loadedBy(file: string, files: Files): string[] {
  return named(files.read(file)).flatMap((name) => {
    const target = name.startsWith('@/') ? name.slice(2) : path.join(path.dirname(file), name);
    if (/\.(png|jpg|svg|json|css|ttf|mp4|webp)$/.test(target)) return [];
    const found = [...ENDINGS.map((end) => target + end), `${target}/index.ts`, `${target}/index.tsx`].filter(files.exists);
    // One that cannot be followed would let the scan pass without having looked.
    if (found.length === 0) {
      throw new Error(
        `${file} loads ${name}, which this scan cannot find. Add its ending to ENDINGS in tests/session-layer-imports.test.ts, or to the files it skips if it is no code.`,
      );
    }
    return found;
  });
}

/** Every file reached from these, with the path that led there. */
function reached(from: string[], files: Files = onDisk): Map<string, string[]> {
  const seen = new Map(from.map((file) => [file, [file]]));
  for (const [file, way] of seen) {
    for (const next of loadedBy(file, files)) if (!seen.has(next)) seen.set(next, [...way, next]);
  }
  return seen;
}

const sessionLayer = readdirSync(path.join(ROOT, 'lib/auth'), { recursive: true, encoding: 'utf8' })
  .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
  .map((file) => path.posix.join('lib/auth', file.split(path.sep).join('/')));

describe('what the session layer loads', () => {
  it('never the gate, however far it is followed', () => {
    expect(sessionLayer).toContain('lib/auth/context.tsx');
    expect(onDisk.exists(GATE)).toBe(true);
    const all = reached(sessionLayer);
    // It was followed out of the folder.
    expect([...all.keys()]).toContain('lib/api/auth-bridge.ts');
    expect(all.get(GATE)).toBeUndefined();
  });

  it('the scan can fail: the gate behind another file, and in each form of an import', () => {
    const app = (between: string): Files => {
      const files: Record<string, string> = {
        'lib/auth/context.tsx': "import {\n  a,\n} from '../between';",
        'lib/between.web.ts': between,
        [GATE]: '',
      };
      return { exists: (file) => file in files, read: (file) => files[file]! };
    };
    const way = (between: string) => reached(['lib/auth/context.tsx'], app(between)).get(GATE);
    for (const line of [
      "import { dropQuestion } from '@/lib/askGate';",
      "export * from './askGate';",
      "import '@/lib/askGate';",
      "const gate = await import('@/lib/askGate');",
      "const gate = require('./askGate');",
    ]) {
      expect(way(line), line).toEqual(['lib/auth/context.tsx', 'lib/between.web.ts', GATE]);
    }
    expect(way("// import { dropQuestion } from '@/lib/askGate';\nconst name = 'askGate';")).toBeUndefined();
    expect(() => way("import x from './gone';")).toThrow('cannot find');
  });
});
