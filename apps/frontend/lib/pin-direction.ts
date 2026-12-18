import { Platform, type TextStyle } from "react-native";

import { answerDirection } from "@/lib/script";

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
 * The web keeps `dir="auto"`, which the browser resolves from the text
 * itself; iOS and Android are given the direction `answerDirection` reads
 * from the text, the same way an answer's blocks are pinned.
 */
export function pinTextDirection(text: string): DirectionPin {
  if (Platform.OS === "web") return { props: { dir: "auto" }, style: null, mark: null };
  return pinDirection(answerDirection(text));
}
