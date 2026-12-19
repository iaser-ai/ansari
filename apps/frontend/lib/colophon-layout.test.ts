// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { LayoutChangeEvent } from 'react-native';

import { colophonFitsOneLine, useColophonStack } from './colophon-layout';

/** The rail's colophon links (#499, stage 2 re-run finding a): one line, or one link per line. */
const layout = (width: number) => ({ nativeEvent: { layout: { x: 0, y: 0, width, height: 22 } } }) as LayoutChangeEvent;

describe('colophonFitsOneLine', () => {
  // Three links, two separators, four gaps of 5.
  const base = { links: [40, 60, 90], separator: 4, gap: 5, available: 228 };

  it('fits when the line is exactly the width, or narrower', () => {
    expect(colophonFitsOneLine(base)).toBe(true); // 190 + 8 + 20 = 218
    expect(colophonFitsOneLine({ ...base, available: 218 })).toBe(true);
  });

  it('does not fit one pixel narrower', () => {
    expect(colophonFitsOneLine({ ...base, available: 217 })).toBe(false);
  });

  it('counts as fitting until every width is measured', () => {
    expect(colophonFitsOneLine({ ...base, links: [40, 0, 90], available: 10 })).toBe(true);
    expect(colophonFitsOneLine({ ...base, available: 0 })).toBe(true);
  });
});

describe('useColophonStack', () => {
  function measure(hook: { current: ReturnType<typeof useColophonStack> }, links: number[], available: number) {
    act(() => {
      hook.current.onSeparator(layout(4));
      links.forEach((width, index) => hook.current.onLink(index)(layout(width)));
      hook.current.onRow(layout(available));
    });
  }

  it('stays one line when it fits (English)', () => {
    const { result } = renderHook(() => useColophonStack(3, 5));
    measure(result, [40, 60, 90], 228);
    expect(result.current.stacked).toBe(false);
  });

  it('stacks when it does not (Arabic at phone width), and returns to one line when it fits again', () => {
    const { result } = renderHook(() => useColophonStack(3, 5));
    measure(result, [70, 95, 90], 228);
    expect(result.current.stacked).toBe(true);
    // Stacked, the separators are gone, but the kept width still counts.
    measure(result, [40, 60, 90], 228);
    expect(result.current.stacked).toBe(false);
  });
});
