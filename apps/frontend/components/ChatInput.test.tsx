// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

const phone = vi.hoisted(() => ({ fontScale: 1 }));
vi.mock('react-native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-native')>()),
  useWindowDimensions: () => ({ width: 375, height: 667, scale: 2, fontScale: phone.fontScale }),
}));

vi.mock('react-native-reanimated', async () => {
  const { View } = await import('react-native');
  return {
    default: { View, createAnimatedComponent: (to: unknown) => to },
    createAnimatedComponent: (to: unknown) => to,
    useAnimatedStyle: () => ({}),
    useReducedMotion: () => true,
    useSharedValue: () => ({ get: () => 0, set: () => {} }),
    withTiming: (to: number) => to,
    Easing: new Proxy({}, { get: () => () => () => 0 }),
    cubicBezier: () => 'ease-out',
    ReduceMotion: { System: 'system' },
  };
});
vi.mock('expo-blur', () => ({ BlurView: () => null }));
vi.mock('expo-glass-effect', () => ({ GlassView: () => null, isLiquidGlassAvailable: () => false }));
vi.mock('@/lib/haptics', () => ({ sendHaptic: () => {} }));
vi.mock('@/components/BrassSendButton', () => ({ BrassSendButton: () => null }));

import { ChatInput } from './ChatInput';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  phone.fontScale = 1;
});

/** A browser's box: never reports less than its own height. */
function browserHeights() {
  vi.spyOn(HTMLTextAreaElement.prototype, 'scrollHeight', 'get').mockImplementation(function (
    this: HTMLTextAreaElement,
  ) {
    const lines = this.value.split('\n').length;
    return Math.max(22 + 20 * lines, parseInt(this.style.height, 10) || 0);
  });
}

it('fits its text on the web when a question is put back, and again when it goes', () => {
  browserHeights();
  const field = (question: string, sent: boolean) => (
    <ChatInput onSend={() => 'keep'} sending={false} restored={{ question, sent }} />
  );
  const { rerender } = render(<ChatInput onSend={() => 'keep'} sending={false} />);
  const height = () => screen.getByTestId('chat-input').style.height;
  expect(height()).toBe('42px');

  rerender(field('one\ntwo', false));
  expect(height()).toBe('62px');

  rerender(field('one\ntwo', true));
  expect(height()).toBe('42px');

  // No taller than the bar's cap.
  rerender(field('1\n2\n3\n4\n5\n6\n7', false));
  expect(height()).toBe('110px');
});

it.each([
  [0.82, 110],
  [1, 110],
  [1.353, 110],
  // Two lines of Inter there are 138 points, with the field's 20 of padding (#595).
  [3.571, 191],
])('lets the field grow to two lines of text at a scale of %s', (fontScale, most) => {
  phone.fontScale = fontScale;
  render(<ChatInput onSend={() => 'keep'} sending={false} />);
  expect(Math.round(parseFloat(getComputedStyle(screen.getByTestId('chat-input')).maxHeight))).toBe(most);
});
