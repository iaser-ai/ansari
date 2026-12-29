import { I18nManager, Platform, type TextStyle } from "react-native";

import { firstStrongDirection } from "@/lib/script";

export type Direction = "ltr" | "rtl";

/** What sets a root <Text>'s base direction, as props, a style and a leading mark. */
export type DirectionPin = {
  props: { dir?: Direction | "auto" };
  style: TextStyle | null;
  mark: string | null;
};

/**
 * What pins a root <Text> to a base direction, per platform.
 *
 * The web takes the `dir` attribute (react-native-web otherwise writes
 * `dir="auto"`), iOS takes `writingDirection`, and Android takes
 * neither, so there the block opens with an invisible directional mark,
 * which its first-strong-character rule then reads. Copy and Share use
 * the message's own text, so the mark never leaves the screen.
 */
export function pinDirection(direction: Direction): DirectionPin {
  return {
    props: Platform.OS === "web" ? { dir: direction } : {},
    style: Platform.OS === "ios" ? { writingDirection: direction } : null,
    mark: Platform.OS === "android" ? (direction === "ltr" ? "\u200E" : "\u200F") : null,
  };
}

/**
 * The pin for words the reader wrote (a question, a thread's title): they
 * read in the direction of their own script, never the interface's, so an
 * Arabic question stays right-to-left in an English interface and an
 * English one left-to-right in an Arabic interface.
 *
 * The web keeps `dir="auto"`, which the browser resolves from the
 * text's first strong character; iOS and Android are given the direction
 * by the same rule (`firstStrongDirection`), so a text mixing both scripts
 * runs and aligns the same way on all three.
 */
export function pinTextDirection(text: string): DirectionPin {
  if (Platform.OS === "web") return { props: { dir: "auto" }, style: null, mark: null };
  const direction = firstStrongDirection(text);
  const pin = pinDirection(direction);
  const interfaceDirection: Direction = I18nManager.isRTL ? "rtl" : "ltr";
  if (direction === interfaceDirection) return pin;
  return { ...pin, style: { ...pin.style, ...ALIGN_AGAINST_INTERFACE } };
}

/**
 * Words in the other script than the interface's also ALIGN by their own
 * script (#499 stage 2, finding 6): an English question in the Arabic
 * interface sits at the left, as the web already had it (`dir="auto"`
 * makes CSS's default `start` the text's own start). Native aligns by the
 * layout instead, so it is told: React Native swaps `'left'` and `'right'`
 * in a right-to-left layout (iOS `RCTResolveTextAlignment`, Android
 * `TextLayoutManager.getTextAlignment`), which makes `'right'` the
 * interface's end on both, and the interface's end is where a text in the
 * other script starts.
 */
const ALIGN_AGAINST_INTERFACE: TextStyle = {
  // physical-direction: React Native swaps it under RTL; it is the interface's end.
  textAlign: "right",
};

/** Whether `text` runs against the interface's direction (`'ltr'` or `'rtl'`). */
export function runsAgainst(text: string, interfaceDirection: Direction): boolean {
  return firstStrongDirection(text) !== interfaceDirection;
}

/** iOS and Android align a text field physically (no RTL swap reaches a TextInput). */
// physical-direction: iOS and Android take a TextInput's alignment as the screen's side.
const FIELD_SIDE = { ltr: "left", rtl: "right" } as const;

/**
 * Every text field's direction (#499 stage 2, finding 2; every field
 * since PR #509's device run): empty, it follows the interface, because
 * what shows is the placeholder, interface text; with words typed, it
 * follows their own script, like a question. Used by the composer, the
 * sign-in fields (`AuthField`) and the search field.
 *
 * The web is told by `dir` (react-native-web's default `dir="auto"` reads
 * an empty field as left-to-right). iOS is told by `writingDirection` and
 * a physical `textAlign`: React Native passes the layout direction into a
 * TextInput's measuring but not into its text attributes, so its natural
 * alignment is always the left. Android is told by the physical
 * `textAlign` alone: `ReactTextInputManager.setTextAlign` maps `'left'` /
 * `'right'` to `Gravity.LEFT` / `RIGHT`, which TextView keeps physical.
 * Left to itself, an EditText aligns by its own text direction, and
 * Android makes a password field's left to right whatever the layout, so
 * the Urdu sheet had its e-mail placeholder at the right and its password
 * placeholder at the left. Typed words take one rule (`firstStrongDirection`)
 * on every platform, so a question reads in the composer as it will once
 * asked.
 */
export function pinFieldDirection(
  text: string,
  interfaceDirection: Direction
): { props: { dir?: Direction }; style: TextStyle | null } {
  const direction = text.trim() === "" ? interfaceDirection : firstStrongDirection(text);
  if (Platform.OS === "web") return { props: { dir: direction }, style: null };
  if (Platform.OS === "ios") {
    return { props: {}, style: { writingDirection: direction, textAlign: FIELD_SIDE[direction] } };
  }
  return { props: {}, style: { textAlign: FIELD_SIDE[direction] } };
}
