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

/** Each `entering` in a source that is given anything but `useEntrance`'s answer, or none. */
function direct(source: string): string[] {
  const fromHook = new Set([...source.matchAll(/const (\w+) = useEntrance\(/g)].map((match) => match[1]));
  return [...source.matchAll(/\bentering=(?:\{([^{}]*)\})?/g)]
    .filter(([, value]) => {
      if (value === undefined) return true;
      // What it can come to: either side of a choice, or the whole of it.
      const branches = value.includes('?') ? value.slice(value.indexOf('?') + 1).split(':') : [value];
      return !branches.every((branch) => branch.trim() === 'undefined' || fromHook.has(branch.trim()));
    })
    .map(([text]) => text.replace(/\s+/g, ' '));
}

it('the scan tells an entrance from the hook from any other', () => {
  const hook = 'const pageEnter = useEntrance(PAGE_ENTER);\n';
  expect(direct(`${hook}<A entering={pageEnter}>`)).toEqual([]);
  expect(direct(`${hook}<A entering={\n fresh(key(item)) ? pageEnter : undefined\n}>`)).toEqual([]);
  for (const planted of [
    '<A entering={PAGE_ENTER}>',
    '<A entering={FadeIn}>',
    '<A entering={FadeIn.duration(200).delay(60)}>',
    '<A entering={fresh ? PAGE_ENTER : undefined}>',
    '<A entering={fresh ? undefined : PAGE_ENTER}>',
    '<A entering={fresh ? pageEnter : FadeIn}>',
    '<A entering={other}>',
    '<A entering={{ from: 0 }}>',
  ]) {
    expect(direct(hook + planted), planted).toHaveLength(1);
  }
});

it('every entrance in the app comes from the hook', () => {
  const root = resolve(__dirname, '..');
  const found = ['app', 'components', 'hooks', 'lib'].flatMap((folder) =>
    readdirSync(join(root, folder), { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.tsx') && !file.includes('.test.'))
      .map((file) => ({ file: join(folder, file), source: readFileSync(join(root, folder, file), 'utf8') })),
  );
  expect(found.filter(({ source }) => /\bentering=/.test(source)).length).toBeGreaterThanOrEqual(6);
  // Exceptions while #532 also changes that file. Whichever of #484 and #532 merges
  // second moves these two through the hook and empties this list.
  const sheet = join('components', 'AuthSheet.tsx');
  expect(found.flatMap(({ file, source }) => direct(source).map((text) => `${file}: ${text}`))).toEqual([
    `${sheet}: entering={FACE_ENTER}`,
    `${sheet}: entering={FACE_ENTER}`,
  ]);
});
