// @vitest-environment jsdom
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { useEntrance } from './useEntrance';

const motion = vi.hoisted(() => ({ reduced: false }));
vi.mock('react-native-reanimated', () => ({ useReducedMotion: () => motion.reduced }));

it('gives no entrance to a reader with animations off', () => {
  const { result, rerender } = renderHook(() => useEntrance('fade'));
  expect(result.current).toBe('fade');
  motion.reduced = true;
  rerender();
  expect(result.current).toBeUndefined();
});

/** An `entering` given an entrance directly: a constant in capitals. */
const DIRECT = /entering=\{[^}]*\b[A-Z]+_ENTER\b/;

it('no screen gives a view its entrance directly', () => {
  expect('<Animated.View entering={PAGE_ENTER}>').toMatch(DIRECT);
  expect('<Animated.View entering={animate ? WAIT_ENTER : undefined}').toMatch(DIRECT);
  expect('<Animated.View entering={pageEnter}>').not.toMatch(DIRECT);

  const root = resolve(__dirname, '..');
  const files = ['app', 'components'].flatMap((folder) =>
    readdirSync(join(root, folder), { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.tsx') && !file.includes('.test.'))
      .map((file) => join(folder, file)),
  );
  expect(files.length).toBeGreaterThan(40);
  // The sign-in sheet's two were seen to land on Android with animations off.
  const direct = files.filter((file) => DIRECT.test(readFileSync(join(root, file), 'utf8')));
  expect(direct).toEqual([join('components', 'AuthSheet.tsx')]);
});
