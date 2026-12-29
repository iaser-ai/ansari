import { describe, expect, it } from 'vitest';

import { backChevron, startSide, towardEnd } from './flip';

describe('flip (#499)', () => {
  it('a move toward the end is rightwards in LTR and leftwards in RTL', () => {
    expect(towardEnd('ltr')).toBe(1);
    expect(towardEnd('rtl')).toBe(-1);
  });

  it('the start edge is the left in LTR and the right in RTL', () => {
    expect(startSide('ltr')).toBe('left');
    expect(startSide('rtl')).toBe('right');
  });

  it('a drawer parked off the start edge: off the left in LTR, off the right in RTL', () => {
    const width = 268;
    expect(-towardEnd('ltr') * width).toBe(-268);
    expect(-towardEnd('rtl') * width).toBe(268);
  });

  it('the back chevron points toward the start', () => {
    expect(backChevron('ltr')).toBe('chevron-left');
    expect(backChevron('rtl')).toBe('chevron-right');
  });
});
