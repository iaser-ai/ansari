import { Platform } from 'react-native';

/**
 * Text alignment by the reading direction rather than by the screen's
 * left and right: `textStart` and `textEnd` mean the start and the end of
 * the layout direction the text sits in.
 *
 * Each platform already reads its values that way, so nothing here
 * depends on the direction:
 *
 * - **Native.** React Native takes only `'left'`, `'right'`, `'center'`,
 *   `'justify'` and `'auto'`, and resolves `'left'` and `'right'` against
 *   the text's own layout direction: in a right-to-left layout `'left'`
 *   is set at the right and `'right'` at the left (iOS
 *   `RCTResolveTextAlignment` in `RCTAttributedTextUtils.mm`; Android
 *   `TextLayoutManager.getTextAlignment`, which picks normal or opposite
 *   alignment against the paragraph's direction). So `'left'` is the
 *   start and `'right'` the end, in both directions. That direction is the
 *   node's own: inside a subtree pinned left-to-right (the legal body)
 *   `'right'` is the right, whatever the interface.
 * - **Web.** react-native-web takes CSS's `'start'` / `'end'` and sets them
 *   physically by the nearest `dir` (its locale context).
 *
 * Until #499 stage 2 the native values were swapped again under RTL,
 * which React Native then swapped back: every `textEnd` sat at the start
 * in Arabic. The device run at `a93d4699` saw no misplacement because the
 * one site that wants the physical right in Arabic (the source folio's
 * verse) was right by that double swap, and the other two (About's year,
 * the legal list markers) are a few pixels from their alternatives. Text
 * that must align by its OWN script rather than the layout's takes
 * `alignTo` (below), or `pinTextDirection` for the reader's words.
 *
 * In a left-to-right interface every value is the one the app used
 * before: `'left'` / `'right'` on native, and on the web `'start'` /
 * `'end'`, which in a left-to-right page are the left and the right.
 */
// Typed as React Native's own values: its types do not list the web's
// `'start'` / `'end'`, which react-native-web passes through to CSS.
type InlineAlign = 'left' | 'right';

export const textStart = Platform.select({
  web: 'start',
  default: 'left',
}) as InlineAlign;

export const textEnd = Platform.select({
  web: 'end',
  default: 'right',
}) as InlineAlign;

/**
 * The alignment that puts a text of `textDirection` at its own start,
 * in a layout of `layoutDirection`: the layout's start when they agree,
 * its end when the text runs against it (an Arabic verse in an English
 * source card sits at the right; in an Arabic one, also at the right).
 */
export function alignTo(textDirection: 'ltr' | 'rtl', layoutDirection: 'ltr' | 'rtl'): InlineAlign {
  return textDirection === layoutDirection ? textStart : textEnd;
}
