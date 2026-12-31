// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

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

afterEach(() => vi.restoreAllMocks());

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
