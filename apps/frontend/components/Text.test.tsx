// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The shared `Text` (#576): what it gives React Native's on iOS, and that it is React Native's elsewhere. */
const native = vi.hoisted(() => ({ os: 'ios', rtl: false, fontScale: 1, drawn: [] as Record<string, unknown>[] }));
vi.mock('react-native', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-native')>();
  return {
    ...actual,
    Text: (props: Record<string, unknown>) => {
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

beforeEach(() => Object.assign(native, { os: 'ios', rtl: false, fontScale: 1, drawn: [] }));
afterEach(cleanup);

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

  it('leaves a text whose margin is not a number', async () => {
    const { Text } = await load();
    render(<Text style={{ marginTop: 'auto' }}>أ</Text>);
    expect(style(native.drawn[0])).toEqual({ marginTop: 'auto' });
  });
});

describe.each(['android', 'web'])('Text on %s', (os) => {
  it('is React Native\'s own', async () => {
    native.os = os;
    native.rtl = true;
    const { Text } = await load();
    const RN = await import('react-native');
    expect(Text).toBe(RN.Text);
    render(<Text>أمر</Text>);
    expect(screen.getByText('أمر')).toBeTruthy();
  });
});
