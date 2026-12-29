import { useCallback, useRef, useState } from "react";
import type { LayoutChangeEvent } from "react-native";

/**
 * How the rail's colophon links lie (#499, stage 2 re-run finding a).
 *
 * The three links (About · Terms · Privacy) sit on one line when the whole
 * line fits the rail. When it does not (every language but English,
 * with today's words: #591), they are stacked, one link per line and no separators, rather
 * than left to wrap: a wrapping row leaves a separator at the end of a
 * line and one link alone on the next.
 */
export type ColophonWidths = {
  /** Each link's own width, as laid out (never wider than the rail). */
  links: readonly number[];
  /** One separator's width. */
  separator: number;
  /** The gap between neighbours in the row (`columnGap`). */
  gap: number;
  /** The width the row has. */
  available: number;
};

/** Whether the links and their separators fit on one line. Unmeasured (any width 0 or missing) counts as fitting. */
export function colophonFitsOneLine({ links, separator, gap, available }: ColophonWidths): boolean {
  if (available <= 0 || links.length === 0 || links.some((width) => !(width > 0))) return true;
  const separators = links.length - 1;
  const children = links.length + separators;
  const line =
    links.reduce((sum, width) => sum + width, 0) + separators * separator + (children - 1) * gap;
  // Half a pixel of slack: layout widths are fractional and rounded per platform.
  return line <= available + 0.5;
}

/**
 * The measurements `colophonFitsOneLine` needs, gathered from the row's
 * own `onLayout` events, and whether to stack. A link's width is its own
 * in both arrangements (the column aligns its children to the start, so
 * none is stretched), so switching never feeds back into the decision.
 * The row starts as one line; a separator is measured there and kept.
 */
export function useColophonStack(count: number, gap: number) {
  const widths = useRef<ColophonWidths>({
    links: Array<number>(count).fill(0),
    separator: 0,
    gap,
    available: 0,
  });
  const [stacked, setStacked] = useState(false);
  const decide = useCallback(() => {
    const fits = colophonFitsOneLine(widths.current);
    // A separator not yet measured would understate the line: wait for it.
    if (!fits || widths.current.separator > 0) setStacked(!fits);
  }, []);
  const onRow = useCallback(
    (event: LayoutChangeEvent) => {
      widths.current = { ...widths.current, available: event.nativeEvent.layout.width };
      decide();
    },
    [decide]
  );
  const onLink = useCallback(
    (index: number) => (event: LayoutChangeEvent) => {
      const links = [...widths.current.links];
      links[index] = event.nativeEvent.layout.width;
      widths.current = { ...widths.current, links };
      decide();
    },
    [decide]
  );
  const onSeparator = useCallback(
    (event: LayoutChangeEvent) => {
      widths.current = { ...widths.current, separator: event.nativeEvent.layout.width };
      decide();
    },
    [decide]
  );
  return { stacked, onRow, onLink, onSeparator };
}
