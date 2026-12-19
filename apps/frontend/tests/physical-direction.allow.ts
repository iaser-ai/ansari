/**
 * What the physical-direction scan (`physical-direction.test.ts`) lets stay
 * physical, each with its reason (#499).
 *
 * An entry with no `text` covers its whole file. With `text`, it covers only
 * the hit whose source text (`left: SIZE / 2 - 9`) equals it, and that line,
 * or one of the three above it, must carry a `physical-direction: <reason>`
 * comment in the code, so the reason is read where the value is. Every entry
 * must still match a hit: a stale one fails the scan.
 *
 * Deliberately physical with no entry, because the scan does not reach them:
 * the ambient video's pan (a transform), the brass mark's emboss (an SVG
 * offset) and `lib/script.ts` (an answer's direction is its own script's).
 * Each carries the same comment at the place. Symmetric hit areas
 * (`hitSlop={{ left: 4, right: 4, … }}`) are not directional and not
 * flagged, so `AnswerMessage`, `CitationChip` and `FootnoteGroup` need no
 * entry. An answer has none either: its layout is logical, run in the
 * answer's own direction (`AnswerProse` pins its root).
 */
export type Exemption = {
  file: string;
  text?: string;
  reason: string;
};

export const EXEMPTIONS: Exemption[] = [
  {
    file: "lib/pin-direction.ts",
    text: 'textAlign: "right"',
    reason:
      "native only: React Native swaps left and right under RTL, so this is the interface's end, where a text in the other script starts",
  },
  {
    file: "components/BrassSendButton.tsx",
    text: "left: SIZE / 2 - 9",
    reason: "the glint is light on metal, on one fixed diagonal",
  },
  {
    file: "components/EdgeSwipe.tsx",
    text: "left: 0",
    reason: "a gesture's hit slop takes physical sides: the start edge's side, chosen by direction (`startSide`)",
  },
  {
    file: "components/EdgeSwipe.tsx",
    text: "right: 0",
    reason: "a gesture's hit slop takes physical sides: the start edge's side, chosen by direction (`startSide`)",
  },
];
