import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DISCLAIMER_MAX_SCALE } from '@/constants/layout';

// At a phone's largest text size the disclaimer ran off the bottom of the home
// screen, which cannot scroll (#591). A browser has no such setting, so the
// end-to-end check cannot see it, and this is a source scan: the screen needs its
// whole provider tree to render. That it fits was looked at on devices.

const source = readFileSync(path.join(__dirname, '..', 'app', 'index.tsx'), 'utf8');

/** The opening tag of the text with this test id. */
function openingTag(testID: string): string {
  const tag = source.split('<Text').find((part) => part.includes(`testID="${testID}"`));
  if (!tag) throw new Error(`no text ${testID}`);
  return tag.slice(0, tag.indexOf('{t('));
}

describe('the home disclaimer at large text sizes (#591)', () => {
  it('stops growing', () => {
    expect(openingTag('home-disclaimer')).toContain('maxFontSizeMultiplier={DISCLAIMER_MAX_SCALE}');
  });

  it('at no more than the size that was seen to fit', () => {
    // Below 1, React Native takes the value for no limit at all.
    expect(DISCLAIMER_MAX_SCALE).toBeGreaterThanOrEqual(1);
    expect(DISCLAIMER_MAX_SCALE).toBeLessThanOrEqual(1.5);
  });

  it('the scan does not find a text that is not there', () => {
    expect(() => openingTag('home-nothing')).toThrow();
  });
});
