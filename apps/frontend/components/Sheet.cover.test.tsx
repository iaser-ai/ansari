// @vitest-environment jsdom
import React, { useEffect, useState } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

/** The app's sheets while the agreement step covers it (#484). */

vi.mock('react-native-reanimated', async () => {
  const { View } = await import('react-native');
  const { useRef } = await import('react');
  const shared = (initial: number) => {
    let value = initial;
    return { get: () => value, set: (next: number) => void (value = next) };
  };
  return {
    default: { View },
    Easing: { bezier: () => () => 0 },
    cubicBezier: () => 'ease-out',
    Extrapolation: { CLAMP: 'clamp' },
    ReduceMotion: { System: 'system' },
    interpolate: () => 0,
    useAnimatedStyle: (style: () => object) => style(),
    useReducedMotion: () => true,
    useSharedValue: (initial: number) => useRef(shared(initial)).current,
    withSpring: (to: number) => to,
    withTiming: (to: number) => to,
  };
});
vi.mock('react-native-worklets', () => ({ scheduleOnRN: (run: () => void) => run() }));
vi.mock('react-native-gesture-handler', async () => {
  const { View } = await import('react-native');
  const chain = (): unknown => new Proxy({}, { get: () => () => chain() });
  return {
    Gesture: { Pan: chain },
    GestureDetector: ({ children }: { children: React.ReactNode }) => children,
    GestureHandlerRootView: View,
  };
});
vi.mock('react-native-keyboard-controller', () => ({ useReanimatedKeyboardAnimation: () => ({}) }));
vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock('@/lib/haptics', () => ({ tapHaptic: () => {} }));

import { Sheet } from '@/components/Sheet';
import { setTermsCovered } from '@/lib/termsCover';

let setOpen!: (open: boolean) => void;
/** How many times a sheet's content was put on screen, however briefly. */
let presented = 0;
function Content() {
  useEffect(() => void (presented += 1), []);
  return <span data-testid="content" />;
}
const onClose = vi.fn(() => setOpen(false));

function Host({ aboveCover }: { aboveCover?: boolean }) {
  const [open, set] = useState(false);
  setOpen = set;
  return (
    <Sheet open={open} onClose={onClose} header={null} aboveCover={aboveCover}>
      <Content />
    </Sheet>
  );
}
const up = () => screen.queryByTestId('content') !== null;
const cover = (covered: boolean) => act(() => setTermsCovered(covered));

afterEach(() => {
  cover(false);
  cleanup();
  onClose.mockClear();
});

describe('a sheet of the app', () => {
  it('that is open closes through its onClose, and stays closed afterwards', () => {
    render(<Host />);
    act(() => setOpen(true));
    expect(up()).toBe(true);
    cover(true);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(up()).toBe(false);
    cover(false);
    expect(up()).toBe(false);
  });

  it('that is opened while covered never presents, and does not appear afterwards', () => {
    presented = 0;
    render(<Host />);
    cover(true);
    act(() => setOpen(true));
    expect(presented).toBe(0);
    expect(up()).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);
    cover(false);
    expect(up()).toBe(false);
  });
});

it('the sign-in sheet (`aboveCover`) stays up, and opens, while covered', () => {
  render(<Host aboveCover />);
  act(() => setOpen(true));
  cover(true);
  expect(up()).toBe(true);
  act(() => setOpen(false));
  expect(up()).toBe(false);
  act(() => setOpen(true));
  expect(up()).toBe(true);
  expect(onClose).not.toHaveBeenCalled();
});
