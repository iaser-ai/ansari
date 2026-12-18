/**
 * The explicit flips (#499). Layout mirrors by itself in a right-to-left
 * interface (logical styles, the platform's mirroring), but a transform or
 * a gesture's translation is physical: `translateX` > 0 is rightwards
 * whatever the language. So whatever moves along the line multiplies by
 * this, written once in terms of start and end.
 *
 * Pure, and a worklet: it runs inside animated styles and gesture callbacks.
 */
import type { Direction } from '@/lib/pin-direction';

export type { Direction };

/** The physical sign of a move toward the end side: +1 (rightwards) in LTR, -1 in RTL. */
export function towardEnd(dir: Direction): 1 | -1 {
  'worklet';
  return dir === 'rtl' ? -1 : 1;
}

/** The physical side the start edge is on, for APIs that take left/right (a gesture's hit slop). */
export function startSide(dir: Direction): 'left' | 'right' {
  'worklet';
  return dir === 'rtl' ? 'right' : 'left';
}

/** The back control's chevron: it points toward the start. */
export function backChevron(dir: Direction): 'chevron-left' | 'chevron-right' {
  return dir === 'rtl' ? 'chevron-right' : 'chevron-left';
}
