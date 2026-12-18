import { I18nManager, Platform } from "react-native";

/**
 * Text alignment by the reading direction rather than by the screen's
 * left and right.
 *
 * There is no one value that means "the start" on every platform.
 * react-native-web takes CSS's `'start'` / `'end'`, which follow the
 * page's `dir`. Native React Native takes only `'auto'`, `'left'`,
 * `'right'`, `'center'` and `'justify'`, so there the start is `'left'`
 * swapped for `'right'` when the app runs right to left. The native
 * direction is read once, at load: it only changes across a reload.
 *
 * Whether native already mirrors a physical `textAlign` under RTL is
 * settled on a device with the first right-to-left language; if it does,
 * the native values become unswapped here, and nowhere else.
 *
 * In a left-to-right interface every value is the one the app used
 * before: `'left'` / `'right'` on native, and on the web `'start'` /
 * `'end'`, which in a left-to-right page are the left and the right.
 */
// Typed as React Native's own values: its types do not list the web's
// `'start'` / `'end'`, which react-native-web passes through to CSS.
type InlineAlign = "left" | "right";

const nativeRTL = Platform.OS !== "web" && I18nManager.isRTL;

export const textStart = Platform.select({
  web: "start",
  default: nativeRTL ? "right" : "left",
}) as InlineAlign;

export const textEnd = Platform.select({
  web: "end",
  default: nativeRTL ? "left" : "right",
}) as InlineAlign;
