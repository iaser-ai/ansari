import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import {
  LK_ID,
  LK_ID_BRACKETED,
  LK_ID_LOOSE,
  PENDING_LK_ID,
  stripInlineCitationMetadata,
  stripStreamingCitations,
  stripUnbackedCitations,
} from '@/lib/citations';
import {
  holdPendingNote,
  MARKS,
  PENDING_MARK,
  stripTranslationNotes,
} from '@/lib/translation-notes';

/**
 * The patterns that clean an answer read a run of spaces once. They used to
 * begin again from each space in it, so their work grew with the square of the
 * run. Two things are shown here: that each finds exactly what it found before,
 * and that its work now grows in step with the text.
 */

// The patterns as they were, kept only here, as the reference.
const OLD_ID = '\\bLK id[ \\t]*:?[ \\t]*(?:[A-Za-z0-9_-]+)';
const OLD_SEP = '[ \\t]*[,;][ \\t]*';
const OLD_MARK =
  '<sup[ \\t]+foot_note=(?:\\d+|"\\d+"|\'\\d+\')[ \\t]*>[ \\t]*\\d+[ \\t]*</sup>';
const OLD_SPACE = '[ \\t\\u00a0]';
const OLD = {
  LK_ID: /\bLK id[ \t]*:?[ \t]*([A-Za-z0-9_-]+)/i,
  LK_ID_BRACKETED: new RegExp(
    `[ \\t]*[(\\[][ \\t]*${OLD_ID}(?:${OLD_SEP}${OLD_ID})*[ \\t]*[)\\]]`,
    'gi',
  ),
  LK_ID_LOOSE: new RegExp(
    `[ \\t]*[,;—–][ \\t]*${OLD_ID}|(?<=[(\\[])[ \\t]*${OLD_ID}${OLD_SEP}|[ \\t]*${OLD_ID}`,
    'gi',
  ),
  PENDING_LK_ID:
    /[ \t]*(?:[(\[,;—–][ \t]*)?\bL(?:K(?:[ \t]+(?:i(?:d(?:[ \t]*:?[ \t]*[A-Za-z0-9_-]*)?)?)?)?)?$/i,
  MARKS: new RegExp(
    `${OLD_SPACE}*${OLD_MARK}(?:${OLD_SPACE}*${OLD_MARK})*(${OLD_SPACE}*)`,
    'gi',
  ),
  PENDING_MARK:
    /[ \t\u00a0]*<(?:s(?:u(?:p(?:[ \t]+(?:f[a-z_]*(?:=["']?\d*["']?[ \t]*(?:>[ \t]*\d*[ \t]*(?:<(?:\/(?:s(?:u(?:p)?)?)?)?)?)?)?)?)?)?)?)?$/i,
};
const NEW: Record<keyof typeof OLD, RegExp> = {
  LK_ID,
  LK_ID_BRACKETED,
  LK_ID_LOOSE,
  PENDING_LK_ID,
  MARKS,
  PENDING_MARK,
};
const NAMES = Object.keys(OLD) as (keyof typeof OLD)[];

/** `stripTranslationNotes` as it was, whole. */
function oldStripNotes(text: string): string {
  return text.replace(
    OLD.MARKS,
    (match: string, after: string, offset: number, whole: string) => {
      const head = whole.slice(0, offset);
      const tail = whole.slice(offset + match.length);
      if (head === '' || /[\n\r]$/.test(head) || /[([{“‘«]$/.test(head)) return '';
      if (
        tail === '' ||
        /^[\n\r]/.test(tail) ||
        /^(?:[,.;:!?)\]}”’»،؛؟]|"(?![\p{L}\p{N}]))/u.test(tail)
      )
        return '';
      return after !== '' || /^"?[\p{L}\p{N}([{“‘«]/u.test(tail) ? ' ' : '';
    },
  );
}
const oldStripInline = (body: string) =>
  oldStripNotes(body).replace(OLD.LK_ID_BRACKETED, '').replace(OLD.LK_ID_LOOSE, '');

/** Every match: where, what, and what each group caught. */
function matches(pattern: RegExp, text: string): string {
  const all = pattern.global
    ? [...text.matchAll(pattern)]
    : [pattern.exec(text)].filter((m) => m !== null);
  return JSON.stringify(all.map((m) => [m.index, ...m]));
}

/**
 * Compares old and new over `texts`. Returns the texts that differ, and how
 * many each pattern matched in at all: a comparison of nothing with nothing
 * would prove nothing.
 */
function compare(texts: Iterable<string>) {
  const differ: string[] = [];
  const matched = Object.fromEntries(NAMES.map((name) => [name, 0]));
  let compared = 0;
  for (const text of texts) {
    compared++;
    for (const name of NAMES) {
      const before = matches(OLD[name], text);
      if (before !== '[]') matched[name]!++;
      if (matches(NEW[name], text) !== before) differ.push(`${name}: ${JSON.stringify(text)}`);
    }
    if (
      stripTranslationNotes(text) !== oldStripNotes(text) ||
      stripInlineCitationMetadata(text) !== oldStripInline(text) ||
      holdPendingNote(text) !== text.replace(OLD.PENDING_MARK, '') ||
      text.replace(PENDING_LK_ID, '') !== text.replace(OLD.PENDING_LK_ID, '')
    )
      differ.push(`output: ${JSON.stringify(text)}`);
  }
  return { compared, matched, differ: differ.slice(0, 10) };
}

/** Every string written in the package's test files and fixtures. */
function suiteStrings(): Set<string> {
  const root = path.resolve(__dirname, '..');
  const files = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' })
    .split('\n')
    .filter((file) => /\.test\.\w+$|fixtures|^e2e\/|sample-citations/.test(file))
    .filter((file) => /\.(?:tsx?|mjs|md)$/.test(file));
  const found = new Set<string>();
  for (const file of files) {
    const source = readFileSync(path.join(root, file), 'utf8');
    if (file.endsWith('.md')) {
      found.add(source);
      continue;
    }
    const visit = (node: ts.Node) => {
      if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node))
        found.add(node.text);
      // A template with its holes filled: the text around a hole, joined.
      if (ts.isTemplateExpression(node))
        found.add([node.head.text, ...node.templateSpans.map((s) => s.literal.text)].join('1'));
      ts.forEachChild(node, visit);
    };
    visit(ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true));
  }
  return found;
}

const NOTE = '<sup foot_note=154649> 1 </sup>';
/** The pieces the patterns are made of, and what may stand around them. */
const ID_PIECES = [
  ' ', '  ', '\t', ' \t ', '\u00a0', '\n', '(', '[', ')', ']', ',', ';', '—', ':',
  'LK id', 'lk ID', 'LK', 'L', 'i', 'LK id 1_2_-1', '1_77', 'x', '.', '[1]',
];
const MARK_PIECES = [
  ' ', '  ', '\t', '\u00a0', ' \u00a0\t', '\n', '<', '<su', '<sup', ' foot_note=', '"', "'", '12',
  '>', '</', '</sup>', NOTE, '<sup foot_note="1">2</sup>', '<sup\tfoot_note=1>', 'x', '.', '(',
];

/** Every sequence of up to three pieces, then longer ones drawn by a fixed seed. */
function* generated(pieces: string[]): Generator<string> {
  for (const a of pieces) {
    yield a;
    for (const b of pieces) {
      yield a + b;
      for (const c of pieces) yield a + b + c;
    }
  }
  let seed = 276;
  const next = (below: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 2 ** 32) * below);
  };
  for (let i = 0; i < 40_000; i++) {
    let text = '';
    for (let n = 4 + next(10); n > 0; n--) text += pieces[next(pieces.length)];
    yield text;
  }
}

describe('the patterns find exactly what they found before', () => {
  it('in every string of the test files and fixtures, and in each as it streams', () => {
    const texts = new Set<string>();
    for (const text of suiteStrings()) {
      texts.add(text);
      // As a stream shows it: every beginning of it.
      if (text.length <= 600) for (let end = 1; end < text.length; end++) texts.add(text.slice(0, end));
    }
    const { compared, matched, differ } = compare(texts);
    expect(differ).toEqual([]);
    expect(compared).toBeGreaterThan(10_000);
    for (const name of NAMES) expect(matched[name], name).toBeGreaterThan(5);
  }, 60_000);

  it.each([
    ['ids', ID_PIECES, ['LK_ID', 'LK_ID_BRACKETED', 'LK_ID_LOOSE', 'PENDING_LK_ID']],
    ['footnote marks', MARK_PIECES, ['MARKS', 'PENDING_MARK']],
  ])('in generated runs of spaces and tabs around %s', (_, pieces, names) => {
    const { matched, differ } = compare(generated(pieces));
    expect(differ).toEqual([]);
    for (const name of names) expect(matched[name], name).toBeGreaterThan(100);
  }, 60_000);
});

/** Texts holding a long run, in each place a pattern could go over it again. */
const SHAPES: ((run: string) => string)[] = [
  (run) => `a${run}b`,
  (run) => `a${run}`,
  (run) => `a (${run}b`,
  (run) => `a,${run}b`,
  (run) => `a LK${run}.`,
  (run) => `a LK id${run}.`,
  (run) => `a LK id:${run}.`,
  (run) => `a (LK id 1${run}.`,
  (run) => `a (LK id 1,${run}.`,
  (run) => `a <sup${run}.`,
  (run) => `a <sup foot_note=1${run}.`,
  (run) => `a <sup foot_note=1>${run}.`,
  (run) => `a <sup foot_note=1>1${run}.`,
  (run) => `a ${NOTE}${run}.`,
  (run) => `a\n${run}Sources${run}x${run}.`,
  (run) => `a\n${run}**${run}Sourc${run}x`,
];
const TEXT_RUNS = [' ', '\t', '\u00a0'];

const TIMES = 16;
const SHORT = 250;
/**
 * The run grows 16 times, so work in step with it grows 16 times and work with
 * its square 256 times. The bar is the middle of the two: four times away from
 * each. It is a ratio of the process's own CPU time, not of the clock, so
 * neither a slow machine nor a busy one moves it. That holds while vitest gives
 * each test file a process of its own (its default pool, `forks`); under
 * `threads` the other files' work would be counted too.
 */
const BAR = 64;

function growth(work: (text: string) => unknown, shape: (run: string) => string, space = ' '): number {
  const texts = [shape(space.repeat(SHORT)), shape(space.repeat(SHORT * TIMES))];
  const least = [Infinity, Infinity];
  for (const text of texts) for (let i = 0; i < 3; i++) work(text);
  for (let sample = 0; sample < 5; sample++) {
    texts.forEach((text, i) => {
      let count = 0;
      let spent = 0;
      const start = process.cpuUsage();
      // Doubled each time, so that asking for the time costs next to nothing.
      for (let batch = 1; spent < 500; batch *= 2) {
        for (let n = 0; n < batch; n++) work(text);
        count += batch;
        const { user, system } = process.cpuUsage(start);
        spent = user + system;
      }
      least[i] = Math.min(least[i]!, spent / count);
    });
  }
  return least[1]! / least[0]!;
}

describe('the work grows in step with a run of spaces', () => {
  it.each(NAMES)('%s: the old pattern is over the bar, the new one under it', (name) => {
    // `LK_ID` goes over a run only after its own words; the others over any run.
    const known = (run: string) => (name === 'LK_ID' ? `a LK id${run}.` : `a${run}b`);
    expect(growth((text) => text.replace(OLD[name], ''), known)).toBeGreaterThan(BAR);
    for (const shape of SHAPES)
      expect(growth((text) => text.replace(NEW[name], ''), shape), shape(' ')).toBeLessThan(BAR);
  }, 60_000);

  it.each([
    ['stripUnbackedCitations', stripUnbackedCitations],
    ['stripStreamingCitations', stripStreamingCitations],
  ])('%s, whole, whatever the space', (_, strip) => {
    for (const space of TEXT_RUNS)
      for (const shape of SHAPES)
        expect(growth((text) => strip(text), shape, space), JSON.stringify(shape(space))).toBeLessThan(BAR);
  }, 60_000);
});
