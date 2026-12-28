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
 * The app's `Text`: React Native's own, drawing Arabic marks whole on iOS
 * (#576) and Android (#590). Every file takes `Text` from here (`tests/arabic-room.test.ts`), so
 * a new style has it without asking.
 *
 * iOS draws a text into a layer the size of the text's own box, so what a
 * line writes past its box is not drawn. A line height below what an Arabic
 * face needs pushes the first line's marks out at the top: the hamza of "أمر"
 * was cut off. Where the style's face has no Arabic and iOS sets it in a
 * system one, the last line loses its marks at the bottom.
 *
 * Padding makes the box larger and an equal negative margin takes the space
 * back, so nothing moves. The web draws past the box and keeps React Native's
 * `Text` itself.
 *
 * Android cuts at the box too, but only because React Native's `Text` starts
 * from `overflow: 'hidden'`. `visible` there draws past the box, and no box
 * changes, so no tap moves. Never give a text the iOS room on Android: its text
 * views take every touch in their box (`hitSlop` cannot shrink them), so the
 * room of one link would take the taps of the link above it.
 *
 * What this rests on, which no test here can see. Look at Arabic on both after
 * an upgrade of React Native:
 *
 * - The blank line above a text with a link is a paragraph of its own, ended by
 *   its newline. That is what keeps its line height from setting the text's.
 * - iOS scales a line height with the text, so the blank line stays as tall as
 *   the negative margin that takes it back.
 * - On Android, `setNativeProps` still reaches a text (`useRepaint`).
 *
 * What to know when using it, on iOS:
 *
 * - A view with `overflow: 'hidden'` close around a text cuts the marks again.
 *   Leave its overflow visible at rest, or give it room as `SwipeToReveal` does.
 * - `onLayout` on a text reports the box with its room.
 * - A `hitSlop` given to a text with room is replaced.
 *
 * A row aligned by `baseline` needs texts of one size: Yoga takes the padding
 * for part of the text, and the room differs with the size.
 */
const { OS } = Platform;

/** Past the box on Android, unless the text's own style asks to be cut. */
const uncut = (style: StyleProp<TextStyle>): TextStyle => ({ overflow: StyleSheet.flatten(style)?.overflow ?? 'visible' });

/**
 * The room above and below, as shares of the font size: enough for every face
 * the app sets, with stacked marks, at any line height of 1.15 times the size
 * or more. The test holds these against the faces' own measures.
 */
export const ROOM_ABOVE = 1.1;
export const ROOM_BELOW = 0.55;
/** React Native's size for a text that names none. */
const DEFAULT_SIZE = 14;

const NONE: Room = {};

const ARABIC = /\p{Script=Arabic}/u;

const isArabic = (child: unknown) => typeof child === 'string' && ARABIC.test(child);

type Child = React.ReactElement<{ children?: React.ReactNode; onPress?: unknown }>;

/**
 * Whether any string or element among a text's children is a `hit`. `unread` is
 * the answer for a component of another kind, whose children cannot be read.
 */
function someChild(
  children: React.ReactNode,
  hit: (child: string | Child) => boolean,
  unread = true,
): boolean {
  if (typeof children === 'string') return hit(children);
  if (Array.isArray(children)) return children.some((child) => someChild(child, hit, unread));
  if (!React.isValidElement(children)) return false;
  const child = children as Child;
  const known = child.type === Text || child.type === NativeText || child.type === React.Fragment;
  return (!known && unread) || hit(child) || someChild(child.props.children, hit, unread);
}

/** Whether a text may hold Arabic script. */
export const mayHoldArabic = (children: React.ReactNode) => someChild(children, isArabic);
/** Whether Arabic script can be seen in a text's children. */
const showsArabic = (children: React.ReactNode) => someChild(children, isArabic, false);

/** Whether a text may hold a link: a text inside it that can be pressed. */
export const mayHoldLink = (children: React.ReactNode) =>
  someChild(children, (child) => typeof child !== 'string' && Boolean(child.props.onPress));

const firstOf = (...values: unknown[]) => values.find((value) => value !== undefined) ?? 0;

/** `hitSlop` reaches the native text, though React Native's types leave it out. */
export type Room = {
  style?: TextStyle;
  hitSlop?: Insets;
  lead?: number;
  /** Android's, for the repaint. */
  ref?: React.RefObject<NativeTextInstance | null>;
};
type NativeTextInstance = React.ComponentRef<typeof NativeText>;

/**
 * What gives `style` its room at this text scale. The room is for drawing
 * only, so a touch in it is left to whatever is beside the text.
 *
 * Nothing for a text that draws a box of its own (a border, a ground) or has a
 * fixed height, which the padding would stretch or fill, and nothing where a
 * margin or padding is not a number.
 *
 * The room above a text with a `link` is a blank first line inside the text
 * (`lead`, its height before scaling) and not padding: iOS looks a touch up in
 * the text without taking the padding above it off, so a tap on one link would
 * open the one on the line below. Copying such a text copies the blank line.
 */
export function arabicRoom(style: StyleProp<TextStyle>, scale: number, link = false): Room {
  const flat = StyleSheet.flatten(style) ?? {};
  if (flat.borderWidth || flat.backgroundColor || flat.height !== undefined) return NONE;
  const size = flat.fontSize ?? DEFAULT_SIZE;
  const lead = Math.ceil(size * ROOM_ABOVE);
  const above = link ? lead * scale : Math.ceil(size * scale * ROOM_ABOVE);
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
  return {
    style: {
      paddingTop: link ? paddingTop : paddingTop + above,
      paddingBottom: paddingBottom + below,
      marginTop: marginTop - above,
      marginBottom: marginBottom - below,
    },
    hitSlop: { top: -above, bottom: -below },
    ...(link ? { lead } : null),
  };
}

type RoomProps = Pick<TextProps, 'style' | 'children' | 'maxFontSizeMultiplier' | 'allowFontScaling'>;

/** Room is a length, which the system does not scale with the text. */
function useTextScale({ maxFontSizeMultiplier, allowFontScaling }: Omit<RoomProps, 'children'>): number {
  const { fontScale } = useWindowDimensions();
  return allowFontScaling === false ? 1 : Math.min(fontScale, maxFontSizeMultiplier || Infinity);
}

function usePlainRoom(props: RoomProps & { children: string }): Omit<Room, 'lead'> {
  const scale = useTextScale(props);
  return I18nManager.isRTL || mayHoldArabic(props.children) ? arabicRoom(props.style, scale) : NONE;
}

/** In milliseconds. Longer than the fades a text has today (`DURATION.state`); 300 was seen to be enough. */
const REST = 300;

/**
 * Works round a fault of React Native 0.88.1 on Android. A text on screen that
 * is updated and keeps its size loses its layout, and `ReactTextView.onDraw`
 * (`views/text/ReactTextView.java`) then draws it by the branch that cuts at the
 * box, whatever its overflow, until it is painted again.
 *
 * So a text that may hold Arabic is asked to paint once more after an update, by
 * setting the overflow it already has as a native prop: nothing is mounted or
 * measured again. Only once it has rested for `REST`: the cut paint has to come
 * first, a fade commits updates of its own that React does not tell of, and a
 * streamed answer must not paint again for every word.
 *
 * This can go when `onDraw` no longer cuts a text that has no layout: open a
 * source from an answer with Arabic in it, close it, and look at the first lines.
 */
function useRepaint({ children, style }: Pick<TextProps, 'children' | 'style'>, inside = false) {
  const text = React.useRef<NativeTextInstance>(null);
  const drawn = React.useRef(false);
  const cut = !inside && (I18nManager.isRTL || mayHoldArabic(children));
  // After every render, since what a render changes in the text is not known here.
  React.useEffect(() => {
    const updated = drawn.current;
    drawn.current = true;
    if (!updated || !cut) return;
    const rested = setTimeout(() => text.current?.setNativeProps({ style: uncut(style) }), REST);
    return () => clearTimeout(rested);
  });
  return text;
}

function useUncut(props: RoomProps & { children: string }): Omit<Room, 'lead'> {
  return { style: uncut(props.style), ref: useRepaint(props) };
}

/**
 * The room as props, for a text that cannot be this `Text` (Reanimated's
 * `Animated.Text`): spread them, then give `style={[own, room.style]}`. For a
 * plain string only: a text that holds a link needs a line that props cannot
 * give, so it has to be a `Text`.
 */
export const useArabicRoom: typeof usePlainRoom =
  OS === 'ios' ? usePlainRoom : OS === 'android' ? useUncut : () => NONE;

/**
 * Whether this is inside another text: a run of its paragraph, with no box of
 * its own to make room in. It follows the React tree and not the native boxes,
 * so a text in a view inside a text (a citation chip's figure) gets no room.
 */
const InsideText = React.createContext(false);

type NativeTextProps = React.ComponentProps<typeof NativeText>;

function RoomyText(props: NativeTextProps) {
  return React.useContext(InsideText) ? <NativeText {...props} /> : <Paragraph {...props} />;
}

function Paragraph(props: NativeTextProps) {
  const { style, children, numberOfLines } = props;
  const scale = useTextScale(props);
  const link = mayHoldLink(children);
  // A blank line is only for a text whose Arabic can be seen, not for one that may have some.
  const arabic = I18nManager.isRTL || (link ? showsArabic(children) : mayHoldArabic(children));
  const { lead, ...room } = arabic ? arabicRoom(style, scale, link) : NONE;
  return (
    <NativeText
      {...props}
      {...room}
      numberOfLines={lead && numberOfLines ? numberOfLines + 1 : numberOfLines}
      style={room.style ? [style, room.style] : style}
    >
      {lead ? <NativeText style={{ fontSize: 1, lineHeight: lead }}>{'\n'}</NativeText> : null}
      <InsideText.Provider value>{children}</InsideText.Provider>
    </NativeText>
  );
}

/** Android's: past its box, and painted again when an update has cut it (`useRepaint`). */
function UncutText({ ref, ...props }: NativeTextProps) {
  const ownRef = useRepaint(props, React.useContext(InsideText));
  // Both, since React Native replaces the native text of one that turns pressable.
  const attach = React.useCallback(
    (text: NativeTextInstance | null) => {
      ownRef.current = text;
      if (typeof ref === 'function') return ref(text);
      if (ref) ref.current = text;
    },
    [ownRef, ref],
  );
  return (
    <NativeText {...props} ref={attach} style={[props.style, uncut(props.style)]}>
      <InsideText.Provider value>{props.children}</InsideText.Provider>
    </NativeText>
  );
}

export const Text = (
  OS === 'ios' ? RoomyText : OS === 'android' ? UncutText : NativeText
) as typeof NativeText;
