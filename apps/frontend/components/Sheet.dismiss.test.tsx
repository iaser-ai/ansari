// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { Platform } from 'react-native';

/**
 * When a sheet says another modal may be raised (#319). On iOS only the
 * platform knows: the exit animation ends before the modal is gone, and a
 * share panel raised in between vanishes with it (seen on the Simulator).
 * Elsewhere the end of the exit is enough.
 */
const modal = vi.hoisted(() => ({ onDismiss: undefined as (() => void) | undefined }));
// `react-native` is react-native-web here (vitest.config.ts); by that name, or
// the original resolves to React Native's own Flow sources.
vi.mock('react-native', async () => ({
  ...(await vi.importActual<object>('react-native-web')),
  Modal: ({ onDismiss, visible, children }: { onDismiss?: () => void; visible: boolean; children: React.ReactNode }) => {
    modal.onDismiss = onDismiss;
    return visible ? <div>{children}</div> : null;
  },
}));
vi.mock('react-native-reanimated', async () => {
  const { View } = await import('react-native');
  return {
    default: { View },
    Extrapolation: { CLAMP: 'clamp' },
    ReduceMotion: { System: 'system' },
    Easing: { bezier: () => () => 0 },
    cubicBezier: () => 'ease-out',
    interpolate: () => 0,
    useAnimatedStyle: () => ({}),
    useReducedMotion: () => false,
    // Parked far below home, so a close finds the exit already made.
    useSharedValue: () => ({ get: () => 1e6, set: () => {} }),
    withSpring: () => 0,
    withTiming: () => 0,
  };
});
vi.mock('react-native-worklets', () => ({ scheduleOnRN: () => {} }));
vi.mock('react-native-gesture-handler', () => {
  const chain: unknown = new Proxy(() => chain, { get: () => () => chain });
  const Box = ({ children }: { children: React.ReactNode }) => <>{children}</>;
  return { Gesture: { Pan: () => chain }, GestureDetector: Box, GestureHandlerRootView: Box };
});
vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock('@/hooks/useShellFrame', () => ({ useShellFrame: () => null }));
vi.mock('@/lib/haptics', () => ({ tapHaptic: () => {} }));

import { Sheet } from '@/components/Sheet';

const webOS = Platform.OS;
afterEach(() => {
  cleanup();
  Platform.OS = webOS;
});

function exitOn(os: typeof Platform.OS) {
  Platform.OS = os;
  const onExited = vi.fn();
  const onDismissed = vi.fn();
  const sheet = (open: boolean) => (
    <Sheet open={open} onClose={() => {}} onExited={onExited} onDismissed={onDismissed} header={null}>
      {null}
    </Sheet>
  );
  const { rerender } = render(sheet(true));
  rerender(sheet(false));
  expect(onExited).toHaveBeenCalledTimes(1);
  return onDismissed;
}

describe('Sheet onDismissed', () => {
  it('on iOS waits for the platform to take the modal away', () => {
    const onDismissed = exitOn('ios');
    expect(onDismissed).not.toHaveBeenCalled();
    act(() => modal.onDismiss?.());
    expect(onDismissed).toHaveBeenCalledTimes(1);
  });

  it.each(['android', 'web'] as const)('on %s comes with the exit, once', (os) => {
    const onDismissed = exitOn(os);
    expect(onDismissed).toHaveBeenCalledTimes(1);
    expect(modal.onDismiss).toBeUndefined();
  });
});
