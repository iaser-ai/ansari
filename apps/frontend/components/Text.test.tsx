// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The shared `Text` (#576): what it gives React Native's on iOS and Android, and that it is React Native's on the web. */
const native = vi.hoisted(() => ({ os: 'ios', rtl: false, fontScale: 1, drawn: [] as Record<string, unknown>[], painted: [] as unknown[] }));
vi.mock('react-native', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-native')>();
  return {
    ...actual,
    Text: ({ ref, ...props }: Record<string, unknown> & { ref?: React.Ref<unknown> }) => {
      const pressable = Boolean(props.onPress);
      // One that turns pressable is another native text, as in React Native.
      React.useImperativeHandle(ref, () => ({ pressable, setNativeProps: (set: unknown) => native.painted.push(set) }), [pressable]);
      native.drawn.push(props);
      return <span>{props.children as React.ReactNode}</span>;
    },
    Platform: { ...actual.Platform, get OS() { return native.os; } },
    I18nManager: { get isRTL() { return native.rtl; } },
    useWindowDimensions: () => ({ width: 390, height: 844, scale: 3, fontScale: native.fontScale }),
  };
});

const load = async () => {
  vi.resetModules();
  return import('./Text');
};
const style = (props: Record<string, unknown>) =>
  Object.assign({}, ...[props.style].flat(5).filter(Boolean)) as Record<string, number>;

beforeEach(() => Object.assign(native, { os: 'ios', rtl: false, fontScale: 1, drawn: [], painted: [] }));
afterEach(cleanup);
afterEach(() => void vi.useRealTimers());

describe('Text on iOS', () => {
  it('gives Arabic room above and below, and takes the same space back', async () => {
    const { Text } = await load();
    render(<Text style={{ fontSize: 20, lineHeight: 26, marginTop: 5, paddingVertical: 2 }}>أمر</Text>);
    expect(style(native.drawn[0])).toMatchObject({
      paddingTop: 24, marginTop: -17, paddingBottom: 13, marginBottom: -11,
    });
    expect(native.drawn[0].hitSlop).toEqual({ top: -22, bottom: -11 });
  });

  it('grows the room with the text size, up to the text\'s own cap', async () => {
    native.fontScale = 3;
    const { Text } = await load();
    render(<><Text style={{ fontSize: 20 }}>أ</Text><Text maxFontSizeMultiplier={1.5} style={{ fontSize: 20 }}>أ</Text><Text allowFontScaling={false} style={{ fontSize: 20 }}>أ</Text></>);
    expect(native.drawn.map((props) => style(props).paddingTop)).toEqual([66, 33, 22]);
  });

  it('leaves a text with no Arabic as it was given, in a left-to-right interface', async () => {
    const { Text } = await load();
    const own = { fontSize: 20 };
    render(<Text style={own}>Welcome <Text>back</Text></Text>);
    for (const props of native.drawn) {
      expect(props.hitSlop).toBeUndefined();
      expect(style(props).paddingTop).toBeUndefined();
    }
    expect(native.drawn[0].style).toBe(own);
    expect(native.drawn.map((props) => props.children)).not.toContain('\n');
  });

  it('gives room to every text in a right-to-left interface, and to one whose words it cannot read', async () => {
    const { Text, mayHoldArabic } = await load();
    const Opaque = () => null;
    expect(mayHoldArabic(['a', <Text key="1">أ</Text>])).toBe(true);
    expect(mayHoldArabic(<Opaque />)).toBe(true);
    expect(mayHoldArabic(['a', 1, null, false, <React.Fragment key="1">b</React.Fragment>])).toBe(false);
    native.rtl = true;
    render(<Text style={{ fontSize: 20 }}>12</Text>);
    expect(style(native.drawn[0]).paddingTop).toBe(22);
  });

  it('gives a text with a link its room above as a first line, not as padding, which would move its taps', async () => {
    const { Text } = await load();
    const own = { fontSize: 20, lineHeight: 30 };
    const link = <Text onPress={() => {}}>link</Text>;
    render(<Text style={own}>أمر {link}</Text>);
    const [outer, lead] = native.drawn;
    expect(style(outer)).toMatchObject({ lineHeight: 30, paddingTop: 0, paddingBottom: 11, marginBottom: -11 });
    expect(style(outer).marginTop).toBeCloseTo(-22);
    expect(lead.children).toBe('\n');
    expect(style(lead).lineHeight).toBeCloseTo(22);
  });

  it('gives that line in a right-to-left interface to a text whose links it cannot see, and never without Arabic', async () => {
    const { Text } = await load();
    const Link = () => null;
    const text = <Text style={{ fontSize: 20 }}>Read <Link /></Text>;
    const { unmount } = render(text);
    expect(native.drawn).toHaveLength(1);
    expect(style(native.drawn[0]).paddingBottom).toBeUndefined();
    unmount();
    native.drawn = [];
    native.rtl = true;
    render(text);
    expect(native.drawn.map((props) => props.children)).toContain('\n');
  });

  it('the hook for an animated text gives padding and never the line a link needs', async () => {
    const { useArabicRoom } = await load();
    let room: object = {};
    const Probe = () => {
      room = useArabicRoom({ style: { fontSize: 20 }, children: 'أمر' });
      return null;
    };
    render(<Probe />);
    expect(room).toEqual({
      style: { paddingTop: 22, paddingBottom: 11, marginTop: -22, marginBottom: -11 },
      hitSlop: { top: -22, bottom: -11 },
    });
    // @ts-expect-error only a plain string: a text with a link has to be a `Text`.
    void (() => useArabicRoom({ children: <b>أمر</b> }));
  });

  it('leaves a text inside a text alone, and keeps the lines a text is limited to', async () => {
    const { Text } = await load();
    render(<Text numberOfLines={2}>أمر <Text style={{ fontSize: 9 }}>إلى <Text onPress={() => {}}>أ</Text></Text></Text>);
    expect(native.drawn.filter((props) => props.children === '\n')).toHaveLength(1);
    expect(native.drawn[0].numberOfLines).toBe(3);
    expect(native.drawn.find((props) => style(props).fontSize === 9)?.style).toEqual({ fontSize: 9 });
  });

  it('leaves a text that draws its own box, or has a fixed height', async () => {
    const { Text } = await load();
    native.rtl = true;
    const boxes = [{ borderWidth: 1 }, { backgroundColor: 'red' }, { height: 20 }];
    render(<>{boxes.map((box, i) => <Text key={i} style={box}>أ</Text>)}</>);
    expect(native.drawn.map((props) => props.style)).toEqual(boxes);
  });

  it('leaves a text whose margin is not a number', async () => {
    const { Text } = await load();
    render(<Text style={{ marginTop: 'auto' }}>أ</Text>);
    expect(style(native.drawn[0])).toEqual({ marginTop: 'auto' });
  });
});

describe('Text on Android (#590)', () => {
  beforeEach(() => Object.assign(native, { os: 'android', rtl: true }));

  it('draws past its box, which stays the size it was, so no tap moves', async () => {
    const { Text } = await load();
    const own = { fontSize: 20, lineHeight: 26, marginTop: 5 };
    const press = () => {};
    render(<Text numberOfLines={2} style={own}>أمر <Text onPress={press}>أ</Text></Text>);
    const [outer, link] = native.drawn;
    expect(style(outer)).toEqual({ ...own, overflow: 'visible' });
    expect(outer.numberOfLines).toBe(2);
    expect(style(link)).toEqual({ overflow: 'visible' });
    expect(link.onPress).toBe(press);
    for (const props of native.drawn) expect(props.hitSlop).toBeUndefined();
    expect(native.drawn).toHaveLength(2);
  });

  it('is still cut where its own style asks for it', async () => {
    const { Text } = await load();
    vi.useFakeTimers();
    const { rerender } = render(<Text style={{ overflow: 'hidden' }}>أ</Text>);
    expect(style(native.drawn[0])).toEqual({ overflow: 'hidden' });
    rerender(<Text style={{ overflow: 'hidden' }}>أمر</Text>);
    vi.advanceTimersByTime(300);
    expect(native.painted).toEqual([{ style: { overflow: 'hidden' } }]);
  });

  it('gives its caller the native text: not again at every render, and the new one when it is replaced', async () => {
    const { Text } = await load();
    const called = vi.fn();
    const held = React.createRef<React.ComponentRef<typeof Text>>();
    const texts = (word: string, onPress?: () => void) => (
      <><Text ref={called} onPress={onPress}>{word}</Text><Text ref={held} onPress={onPress}>{word}</Text></>
    );
    const { rerender, unmount } = render(texts('أ'));
    const first = held.current;
    rerender(texts('أمر'));
    expect(called).toHaveBeenCalledTimes(1);
    expect(called.mock.lastCall![0]).toHaveProperty('setNativeProps');
    expect(held.current).toBe(first);

    rerender(texts('أمر', () => {}));
    expect(held.current).toHaveProperty('setNativeProps');
    expect(held.current).not.toBe(first);
    expect(called.mock.lastCall![0]).not.toBe(called.mock.calls[0]![0]);
    unmount();
    expect(held.current).toBeNull();
    expect(called.mock.lastCall![0]).toBeNull();
  });

  it('gives an animated text the same, and no room', async () => {
    const { useArabicRoom } = await load();
    let room: object = {};
    const Probe = () => {
      room = useArabicRoom({ style: { fontSize: 20 }, children: 'أمر' });
      return null;
    };
    render(<Probe />);
    expect(room).toEqual({ style: { overflow: 'visible' }, ref: { current: null } });
  });

  // React Native 0.88.1 cuts a text that is updated and keeps its size, until its next paint.
  it('paints a text that may hold Arabic once more, when its updates have stopped', async () => {
    vi.useFakeTimers();
    Object.assign(native, { rtl: false });
    const { Text } = await load();
    const { rerender } = render(<Text>أ</Text>);
    vi.advanceTimersByTime(1000);
    expect(native.painted).toEqual([]);
    for (const word of ['أم', 'أمر', 'أمر ا']) {
      rerender(<Text>{word}</Text>);
      vi.advanceTimersByTime(299);
    }
    expect(native.painted).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(native.painted).toEqual([{ style: { overflow: 'visible' } }]);
    vi.advanceTimersByTime(1000);
    expect(native.painted).toHaveLength(1);
  });

  it('paints an animated text once more too', async () => {
    vi.useFakeTimers();
    const { useArabicRoom } = await load();
    const RN = await import('react-native');
    const Title = ({ children }: { children: string }) => <RN.Text {...useArabicRoom({ children })}>{children}</RN.Text>;
    const { rerender } = render(<Title>أ</Title>);
    rerender(<Title>أمر</Title>);
    vi.advanceTimersByTime(300);
    expect(native.painted).toHaveLength(1);
  });

  it('never paints again a text with no Arabic, a run inside a text, or one that is gone', async () => {
    vi.useFakeTimers();
    Object.assign(native, { rtl: false });
    const { Text } = await load();
    const latin = render(<Text>One</Text>);
    latin.rerender(<Text>One <Text>two</Text></Text>);
    vi.advanceTimersByTime(1000);
    expect(native.painted).toEqual([]);

    const arabic = render(<Text>أ <Text>أ</Text></Text>);
    arabic.rerender(<Text>أ <Text>أم</Text></Text>);
    vi.advanceTimersByTime(1000);
    expect(native.painted).toHaveLength(1);

    arabic.rerender(<Text>أمر</Text>);
    arabic.unmount();
    vi.advanceTimersByTime(1000);
    expect(native.painted).toHaveLength(1);
  });
});

it.each(['ios', 'web'])('a text on %s is never painted again', async (os) => {
  vi.useFakeTimers();
  Object.assign(native, { os, rtl: true });
  const { Text } = await load();
  const { rerender } = render(<Text>أ</Text>);
  rerender(<Text>أمر</Text>);
  vi.advanceTimersByTime(1000);
  expect(native.painted).toEqual([]);
});

describe('Text on the web', () => {
  it('is React Native\'s own', async () => {
    native.os = 'web';
    native.rtl = true;
    const { Text } = await load();
    const RN = await import('react-native');
    expect(Text).toBe(RN.Text);
    render(<Text>أمر</Text>);
    expect(screen.getByText('أمر')).toBeTruthy();
  });
});
