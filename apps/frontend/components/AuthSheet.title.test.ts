import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * The sign-in title takes the column's exact width (#509, the Mac's last
 * check: Android drew "Welcome" of "Welcome back", or nothing). Android's
 * prepared text layout draws the layout made when the text was measured,
 * chosen by size alone; a title sized to its own text (`alignItems: 'center'`
 * on its column) can be drawn with a layout wrapped at a narrower pass. A
 * stretched title is measured at one exact width every time. jsdom cannot
 * show the Android draw, so this pins the style.
 */
const SOURCE = readFileSync(resolve(__dirname, 'AuthSheet.tsx'), 'utf8');

/** A style entry of the StyleSheet, by name. */
export function styleBlock(source: string, name: string): string {
  return new RegExp(`\\n  ${name}: \\{([\\s\\S]*?)\\n  \\},`).exec(source)?.[1] ?? '';
}

describe('the sign-in title', () => {
  it("is stretched to its column, centred by its text alignment", () => {
    const title = styleBlock(SOURCE, 'title');
    expect(title).toMatch(/alignSelf: 'stretch'/);
    expect(title).toMatch(/textAlign: 'center'/);
    // The title is the element that wears it.
    expect(SOURCE).toMatch(/style=\{\[styles\.title, \{ color: colors\.strongForeground \}, titleRoom\.style\]\}/);
  });

  it('FAILS on the old style (near miss: the same block with it)', () => {
    const old = "\n  title: {\n    fontSize: 23,\n    textAlign: 'center',\n  },";
    expect(styleBlock(old, 'title')).not.toMatch(/alignSelf: 'stretch'/);
    expect(styleBlock(old.replace("'center',", "'center',\n    alignSelf: 'stretch',"), 'title')).toMatch(/alignSelf: 'stretch'/);
  });
});
