/**
 * The suggestion shelf as it steps aside: `gone` runs 0 to 1, and `height` is
 * what its content took at rest, 0 until measured.
 *
 * At rest the height is `auto` and not left out: on native a key that leaves an
 * animated style keeps its last value, and the shelf stayed at nothing (#484).
 */
export function shelfCollapse(gone: number, height: number) {
  'worklet';
  return {
    opacity: 1 - gone,
    marginBottom: -12 * gone,
    transform: [{ translateY: 6 * gone }],
    // Collapsed chips must not eat taps meant for the composer.
    pointerEvents: gone > 0.05 ? ('none' as const) : ('auto' as const),
    height: gone > 0 && height > 0 ? (1 - gone) * height : ('auto' as const),
  };
}

/**
 * The height to collapse from, after a layout reported `measured`. Only one
 * taken at rest counts: a collapsing shelf's content is laid out within what is
 * left of it, so it would report nothing and have nothing to come back to.
 */
export const shelfHeight = (gone: number, measured: number, known: number) =>
  gone === 0 ? measured : known;
