import { expect, it } from 'vitest';

import { shelfCollapse, shelfHeight } from './shelf-collapse';

it('is as tall as its content at rest, and says so rather than leaving the height out', () => {
  expect(shelfCollapse(0, 65)).toMatchObject({ height: 'auto', opacity: 1, pointerEvents: 'auto' });
  expect(shelfCollapse(0.5, 65).height).toBe(32.5);
  expect(shelfCollapse(1, 65)).toMatchObject({ height: 0, opacity: 0, pointerEvents: 'none' });
  expect(shelfCollapse(1, 0).height).toBe('auto');
});

it('keeps the height it had at rest while it is collapsed', () => {
  expect(shelfHeight(0, 65, 0)).toBe(65);
  expect(shelfHeight(1, 0, 65)).toBe(65);
  expect(shelfHeight(0.4, 39, 65)).toBe(65);
  expect(shelfHeight(0, 80, 65)).toBe(80);
});
