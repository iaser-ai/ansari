import React from 'react';
import {
  I18nManager,
  Platform,
  StyleSheet,
  Text as NativeText,
  useWindowDimensions,
  type Insets,
  type StyleProp,
  type TextProps,
  type TextStyle,
} from 'react-native';

/**
 * The app's `Text`: React Native's own, with room for Arabic marks on iOS
 * (#576). Every file takes `Text` from here (`tests/arabic-room.test.ts`), so
 * a new style has the room without asking for it.
 *
 * iOS draws a text into a layer the size of the text's own box, so what a
 * line writes past its box is not drawn. A line height below what an Arabic
 * face needs pushes the first line's marks out at the top: the hamza of "أمر"
 * was cut off. Where the style's face has no Arabic and iOS sets it in a
 * system one, the last line loses its marks at the bottom.
 *
 * Padding makes the box larger and an equal negative margin takes the space
 * back, so nothing moves. The web draws past the box and keeps React Native's
 * `Text` itself. So does Android, though it cuts the first line as iOS does:
 * its text views take every touch in their box (`hitSlop` cannot shrink them),
 * so the room of one link would take the taps of the link above it. The two
 * places there with nothing to press above a text make room themselves
 * (`TermsStep`, `BlockingScreen`).
 *
 * A row aligned by `baseline` needs texts of one size: Yoga takes the padding
 * for part of the text, and the room differs with the size.
 */
const CLIPS = Platform.OS === 'ios';

/**
 * The room above and below, as shares of the font size: enough for every face
 * the app sets, with stacked marks, at any line height of 1.15 times the size
 * or more. The test holds these against the faces' own measures.
 */
export const ROOM_ABOVE = 1.1;
export const ROOM_BELOW = 0.55;
/**
 * The least line height, over the font size, of a text that holds a link and
 * is set in one of the interface's Arabic faces: enough for "أُمَّة" whole.
 */
export const LINKED_LINE = 2.05;
/** React Native's size for a text that names none. */
const DEFAULT_SIZE = 14;

const NONE: Room = {};

const ARABIC = /\p{Script=Arabic}/u;

type Child = React.ReactElement<{ children?: React.ReactNode; onPress?: unknown }>;

/**
 * Whether any string or element among a text's children is a `hit`; true for
 * a component of another kind, whose own children cannot be read from here.
 */
function someChild(children: React.ReactNode, hit: (child: string | Child) => boolean): boolean {
  if (typeof children === 'string') return hit(children);
  if (Array.isArray(children)) return children.some((child) => someChild(child, hit));
  if (!React.isValidElement(children)) return false;
  const child = children as Child;
  const known = child.type === Text || child.type === NativeText || child.type === React.Fragment;
  return !known || hit(child) || someChild(child.props.children, hit);
}

/** Whether a text may hold Arabic script. */
export const mayHoldArabic = (children: React.ReactNode) =>
  someChild(children, (child) => typeof child === 'string' && ARABIC.test(child));

/** Whether a text may hold a link: a text inside it that can be pressed. */
export const mayHoldLink = (children: React.ReactNode) =>
  someChild(children, (child) => typeof child !== 'string' && Boolean(child.props.onPress));

const firstOf = (...values: unknown[]) => values.find((value) => value !== undefined) ?? 0;

/** `hitSlop` reaches the native text, though React Native's types leave it out. */
export type Room = { style?: TextStyle; hitSlop?: Insets };

/**
 * What gives `style` its room at this text scale. The room is for drawing
 * only, so a touch in it is left to whatever is beside the text.
 *
 * Nothing for a text that draws a box of its own (a border, a ground) or has a
 * fixed height, which the padding would stretch or fill, and nothing where a
 * margin or padding is not a number.
 *
 * `linked` leaves out the room above: iOS looks a touch up in the text without
 * taking the padding above it off, so a tap on one link would open the one on
 * the line below. The interface's Arabic faces get a line height instead.
 */
export function arabicRoom(style: StyleProp<TextStyle>, scale: number, linked = false): Room {
  const flat = StyleSheet.flatten(style) ?? {};
  if (flat.borderWidth || flat.backgroundColor || flat.height !== undefined) return NONE;
  const size = flat.fontSize ?? DEFAULT_SIZE;
  const above = linked ? 0 : Math.ceil(size * scale * ROOM_ABOVE);
  const below = Math.ceil(size * scale * ROOM_BELOW);
  const paddingTop = firstOf(flat.paddingTop, flat.paddingVertical, flat.padding);
  const paddingBottom = firstOf(flat.paddingBottom, flat.paddingVertical, flat.padding);
  const marginTop = firstOf(flat.marginTop, flat.marginVertical, flat.margin);
  const marginBottom = firstOf(flat.marginBottom, flat.marginVertical, flat.margin);
  if (
    typeof paddingTop !== 'number' ||
    typeof paddingBottom !== 'number' ||
    typeof marginTop !== 'number' ||
    typeof marginBottom !== 'number'
  ) {
    return NONE;
  }
  const tall = linked && flat.lineHeight && flat.fontFamily?.startsWith('Noto');
  return {
    style: {
      paddingTop: paddingTop + above,
      paddingBottom: paddingBottom + below,
      marginTop: marginTop - above,
      marginBottom: marginBottom - below,
      ...(tall ? { lineHeight: Math.max(flat.lineHeight as number, size * LINKED_LINE) } : null),
    },
    hitSlop: { top: -above, bottom: -below },
  };
}

type RoomProps = Pick<TextProps, 'style' | 'children' | 'maxFontSizeMultiplier' | 'allowFontScaling'>;

function useRoom({ style, children, maxFontSizeMultiplier, allowFontScaling }: RoomProps): Room {
  const { fontScale } = useWindowDimensions();
  if (!I18nManager.isRTL && !mayHoldArabic(children)) return NONE;
  // Room is a length, which the system does not scale with the text.
  const scale = allowFontScaling === false ? 1 : Math.min(fontScale, maxFontSizeMultiplier || Infinity);
  return arabicRoom(style, scale, mayHoldLink(children));
}

/**
 * The room as props, for a text that cannot be this `Text` (Reanimated's
 * `Animated.Text`): spread them, then give `style={[own, room.style]}`.
 */
export const useArabicRoom: (props: RoomProps) => Room = CLIPS ? useRoom : () => NONE;

function RoomyText(props: React.ComponentProps<typeof NativeText>) {
  const room = useRoom(props);
  return <NativeText {...props} {...room} style={room.style ? [props.style, room.style] : props.style} />;
}

export const Text = (CLIPS ? RoomyText : NativeText) as typeof NativeText;
