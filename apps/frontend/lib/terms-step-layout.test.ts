import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// The root layout needs its whole provider tree to render, so where it mounts
// the agreement step (#484) is checked in its source, as
// `public-paths-layout.test.ts` does for the public pages. How the step is
// keyed is tested by behaviour, in `components/TermsStep.test.tsx`.
const read = (file: string) => readFileSync(path.join(__dirname, '..', file), 'utf8');
const layout = read('app/_layout.tsx');

/** The elements that decide what covers what, in the order they appear. */
const mounts = (source: string) =>
  source.match(
    /<\/?(?:AuthProvider|GestureHandlerRootView|UnderCover|AuthGate|TermsStepHost|ToastStack|AuthSheet)\b/g,
  );

/** The opening tag of each `Sheet` a source draws. A `>` inside braces does not end it. */
function sheetsIn(source: string): string[] {
  return [...source.matchAll(/<Sheet(?=[\s>])/g)].map(({ index }) => {
    let depth = 0;
    let end = index;
    for (; end < source.length; end += 1) {
      if (source[end] === '{') depth += 1;
      else if (source[end] === '}') depth -= 1;
      else if (source[end] === '>' && depth === 0) break;
    }
    return source.slice(index, end);
  });
}
const presentsAbove = (tag: string) => /\saboveCover(?=[\s=]|$)/.test(tag);

const ORDER = [
  '<AuthProvider',
  '<GestureHandlerRootView',
  '<UnderCover',
  '<AuthGate',
  '</AuthGate',
  '</UnderCover',
  '<TermsStepHost',
  '<ToastStack',
  '<AuthSheet',
  '</GestureHandlerRootView',
  '</AuthProvider',
];

describe('_layout mounts the agreement step', () => {
  it('over the whole app, inside the session provider and the root, under the notices', () => {
    expect(mounts(layout)).toEqual(ORDER);
  });

  it('the scan can fail (a near-miss: the step inside what it covers)', () => {
    const planted = layout
      .replace('<TermsStepHost />', '')
      .replace('</UnderCover>', '<TermsStepHost /></UnderCover>');
    expect(mounts(planted)).not.toEqual(ORDER);
  });

  it('the sign-in sheet, and no other, may present above the cover', () => {
    const sheets = ['app', 'components'].flatMap((folder) =>
      readdirSync(path.join(__dirname, '..', folder), { recursive: true, encoding: 'utf8' })
        .filter((file) => file.endsWith('.tsx') && !file.includes('.test.'))
        .map((file) => path.join(folder, file))
        .filter((file) => sheetsIn(read(file)).length > 0),
    );
    // Found, not listed, so a new sheet is held to it too.
    expect(sheets).toEqual(expect.arrayContaining(['AuthSheet', 'ShareSheet'].map((name) => path.join('components', `${name}.tsx`))));
    expect(sheets.length).toBeGreaterThanOrEqual(5);
    const above = sheets.filter((file) => sheetsIn(read(file)).some(presentsAbove));
    expect(above).toEqual([path.join('components', 'AuthSheet.tsx')]);
  });

  it('the scan sees a sheet that asks to present above it, however it is written', () => {
    for (const planted of [
      '<Sheet open aboveCover onClose={close}>',
      '<Sheet\n  open={open}\n  onClose={() => close()}\n  aboveCover\n>',
      '<Sheet open={a > b} aboveCover={true}>',
      '<Sheet aboveCover={tall}>',
    ]) {
      expect(sheetsIn(planted).some(presentsAbove), planted).toBe(true);
    }
    for (const near of ['<Sheet open onClose={close}>', '<Sheet open={open} title="aboveCover">', '<SheetHeader aboveCover>']) {
      expect(sheetsIn(near).some(presentsAbove), near).toBe(false);
    }
  });
});
