// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { createRequire } from 'node:module';
import { cleanup, render } from '@testing-library/react';
import { StyleSheet, type ImageProps, type ImageStyle } from 'react-native';

/**
 * The grain on a phone (#643). The suite renders through react-native-web,
 * whose `Image` does not size itself as React Native's does, so the rule is
 * applied here: the picture's own size comes first in the style and the
 * caller's style after it (`Libraries/Image/Image.ios.js` and
 * `Image.android.js`).
 */
const TILE = { width: 96, height: 96 };

const phone = vi.hoisted(() => ({
  OS: 'ios',
  density: 3,
  isRTL: false,
  image: null as ImageProps | null,
}));

vi.mock('react-native', async (importOriginal) => {
  const real = await importOriginal<typeof import('react-native')>();
  return {
    ...real,
    Platform: {
      ...real.Platform,
      get OS() {
        return phone.OS;
      },
    },
    PixelRatio: { get: () => phone.density },
    I18nManager: {
      get isRTL() {
        return phone.isRTL;
      },
    },
    Image: (props: ImageProps) => {
      phone.image = props;
      return null;
    },
  };
});
vi.mock('react-native-reanimated', async () => {
  const { View } = await import('react-native');
  return {
    default: { View, createAnimatedComponent: (component: unknown) => component },
    Easing: { bezier: () => () => 0 },
    cubicBezier: () => 'ease-out',
    useSharedValue: (initial: number) => ({ get: () => initial, set: () => {} }),
    useAnimatedStyle: (fn: () => object) => fn(),
    withTiming: (v: unknown) => v,
  };
});

// The component takes its tile with Metro's `require`, which Node cannot read.
const Module = createRequire(import.meta.url)('node:module') as {
  _extensions: Record<string, (m: { exports: unknown }) => void>;
  _resolveFilename: (request: string, ...rest: unknown[]) => string;
};
const TILE_REQUEST = '@/assets/images/grain.png';
const resolveFilename = Module._resolveFilename;
beforeAll(() => {
  Module._resolveFilename = (request, ...rest) =>
    request === TILE_REQUEST ? 'grain.png' : resolveFilename(request, ...rest);
  Module._extensions['.png'] = (m) => {
    m.exports = 1;
  };
});
afterAll(() => {
  Module._resolveFilename = resolveFilename;
  delete Module._extensions['.png'];
});

/** The style React Native ends up with for the grain. */
async function grainStyle(): Promise<ImageStyle> {
  const { PaperBackground } = await import('@/components/PaperBackground');
  render(<PaperBackground />);
  expect(phone.image?.resizeMode).toBe('repeat');
  return StyleSheet.flatten([TILE, phone.image?.style]) as ImageStyle;
}

/** How much of the page a side covers, once scaled. */
function covered(side: ImageStyle['width'], scale: number): number {
  expect(side).toMatch(/^[\d.]+%$/);
  return parseFloat(String(side)) * scale;
}

describe('the grain on a phone', () => {
  beforeEach(() => {
    vi.resetModules();
    Object.assign(phone, { OS: 'ios', density: 3, isRTL: false, image: null });
  });
  afterEach(cleanup);

  it('covers the whole page on iOS, which repeats the tile in points', async () => {
    const style = await grainStyle();
    expect(covered(style.width, 1)).toBe(100);
    expect(covered(style.height, 1)).toBe(100);
    expect(style).toMatchObject({ position: 'absolute', top: 0, start: 0 });
    expect(style.transform).toBeUndefined();
  });

  it.each([1, 2.625, 3.5])(
    'covers the whole page on Android at density %s, with the tile scaled to points',
    async (density) => {
      Object.assign(phone, { OS: 'android', density });
      const style = await grainStyle();
      // Android's tile is 96 pixels, so 96 points is the density over again.
      expect(style.transform).toEqual([{ scale: density }]);
      // Enough for the rounding and no more: the grain's bitmap is this size.
      expect(covered(style.width, density)).toBeGreaterThan(100);
      expect(covered(style.width, density)).toBeLessThan(105);
      expect(covered(style.height, density)).toBeGreaterThan(100);
      expect(covered(style.height, density)).toBeLessThan(105);
      expect(style).toMatchObject({ position: 'absolute', top: 0, start: 0 });
      expect(style.transformOrigin).toBe('top left');
    }
  );

  it('grows from the right on Android in a right-to-left layout', async () => {
    Object.assign(phone, { OS: 'android', isRTL: true });
    expect((await grainStyle()).transformOrigin).toBe('top right');
  });
});
