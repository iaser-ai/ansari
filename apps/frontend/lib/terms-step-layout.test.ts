import { readFileSync } from 'node:fs';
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
    /<\/?(?:RouteAuthProvider|GestureHandlerRootView|UnderCover|AuthGate|TermsStepHost|ToastStack|AuthSheet)\b/g,
  );

const ORDER = [
  '<RouteAuthProvider',
  '<GestureHandlerRootView',
  '<UnderCover',
  '<AuthGate',
  '</AuthGate',
  '</UnderCover',
  '<TermsStepHost',
  '<ToastStack',
  '<AuthSheet',
  '</GestureHandlerRootView',
  '</RouteAuthProvider',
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
    const above = ['AuthSheet', 'LanguageSheet', 'MessageActionSheet', 'SourcePanel'].filter((name) =>
      /^\s+aboveCover$/m.test(read(`components/${name}.tsx`)),
    );
    expect(above).toEqual(['AuthSheet']);
  });
});
