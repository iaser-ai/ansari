// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import React from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Where the words of a question stand in their bubble (#596). */
const native = vi.hoisted(() => ({ os: 'ios', rtl: true, fontScale: 1, drawn: [] as Record<string, unknown>[] }));
vi.mock('react-native', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-native')>();
  return {
    ...actual,
    Text: (props: Record<string, unknown>) => {
      native.drawn.push(props);
      return <span>{props.children as React.ReactNode}</span>;
    },
    Platform: { ...actual.Platform, get OS() { return native.os; } },
    I18nManager: { get isRTL() { return native.rtl; } },
    useWindowDimensions: () => ({ width: 390, height: 844, scale: 3, fontScale: native.fontScale }),
  };
});

type Style = { top?: number; fontSize: number; lineHeight: number; fontFamily: string };
async function drawn(text: string): Promise<Style> {
  vi.resetModules();
  native.drawn = [];
  const { AskedQuestion } = await import('./AskedQuestion');
  render(<AskedQuestion text={text} />);
  return Object.assign({}, ...[native.drawn[0]!.style].flat(5).filter(Boolean));
}

/** A face's own measures, as shares of the font size, read from its file. */
function face(name: string) {
  const [family, weight] = name.split('_') as [string, string];
  const folder = family === 'Inter' ? 'inter' : 'noto-sans-arabic';
  const font = readFileSync(resolve(__dirname, `../node_modules/@expo-google-fonts/${folder}/${weight}/${name}.ttf`));
  const tables: Record<string, number> = {};
  for (let i = 0; i < font.readUInt16BE(4); i += 1) {
    tables[font.toString('latin1', 12 + i * 16, 16 + i * 16)] = font.readUInt32BE(20 + i * 16);
  }
  const em = font.readUInt16BE(tables.head! + 18);
  return {
    ascent: font.readInt16BE(tables.hhea! + 4) / em,
    descent: -font.readInt16BE(tables.hhea! + 6) / em,
    capital: font.readInt16BE(tables['OS/2']! + 88) / em,
  };
}

/** How far above the middle of its line iOS draws a capital's own middle, in points. */
function high({ fontSize, lineHeight, fontFamily, top = 0 }: Style) {
  const { ascent, descent, capital } = face(fontFamily);
  // React Native lifts the letters by half of what a line has to spare, and by nothing when it has none.
  const lift = Math.max(0, (lineHeight - (ascent + descent) * fontSize) / 2);
  return descent * fontSize + lift + (capital * fontSize) / 2 - lineHeight / 2 - top;
}

beforeEach(() => Object.assign(native, { os: 'ios', rtl: true, fontScale: 1 }));
afterEach(cleanup);

describe('a question in its bubble', () => {
  it('is centred on iOS in a right-to-left interface', async () => {
    const style = await drawn('What breaks the fast?');
    expect(style.fontFamily).toBe('NotoSansArabic_500Medium');
    expect(Math.abs(high(style))).toBeLessThan(1);
    // Without it the words are high, as the Simulator showed: 5.5 points.
    expect(high({ ...style, top: 0 })).toBeGreaterThan(5);
  });

  it('is let down by half of what the line lacks for its face, whatever its script', async () => {
    const { ascent, descent } = face('NotoSansArabic_500Medium');
    for (const text of ['What breaks the fast?', 'ما الذي يفطر الصائم؟', 'روزہ کن چیزوں سے ٹوٹتا ہے؟']) {
      const { top, fontSize, lineHeight } = await drawn(text);
      expect(top).toBeCloseTo(((ascent + descent) * fontSize - lineHeight) / 2, 5);
    }
  });

  it('is let down by more as the text grows', async () => {
    const { top } = await drawn('a');
    native.fontScale = 2;
    expect((await drawn('a')).top).toBeCloseTo(2 * top!, 5);
  });

  it('is not moved in a left-to-right interface, where its face fits the line', async () => {
    native.rtl = false;
    const style = await drawn('What breaks the fast?');
    expect(style).not.toHaveProperty('top');
    expect(style.fontFamily).toBe('Inter_500Medium');
    expect(Math.abs(high(style))).toBeLessThan(0.1);
  });

  it.each(['android', 'web'])('is not moved on %s, which centres the line itself', async (os) => {
    native.os = os;
    expect(await drawn('What breaks the fast?')).not.toHaveProperty('top');
  });
});
