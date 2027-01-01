// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

/**
 * The sign-in card on iOS and Android (#466, spec section 5): the native
 * cells of the button table, live since phase 6. Platform.OS is set per
 * test; the provider modules are stood in for at their boundary.
 * The set-up mirrors AuthSheet.providers.test.tsx.
 */

const os = vi.hoisted(() => ({ value: 'ios' }));
vi.mock('react-native', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-native')>();
  return {
    ...actual,
    Platform: {
      ...actual.Platform,
      get OS() {
        return os.value;
      },
    },
  };
});

vi.mock('react-native-reanimated', async () => {
  const { Text, View } = await import('react-native');
  const chain = (): unknown => new Proxy({}, { get: () => () => chain() });
  return {
    default: { View, Text },
    FadeIn: chain(),
    ReduceMotion: { System: 'system' },
    useReducedMotion: () => false,
    Easing: { bezier: () => () => 0 },
    cubicBezier: () => 'ease-out',
    useAnimatedStyle: (fn: () => object) => fn(),
  };
});
vi.mock('react-native-keyboard-controller', () => ({
  useReanimatedKeyboardAnimation: () => ({ height: { value: 0 } }),
}));
vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock('@expo/vector-icons', () => ({ Feather: () => null }));
vi.mock('expo-router', () => ({ router: { push: vi.fn() } }));
vi.mock('@/lib/haptics', () => ({ tapHaptic: () => {} }));
vi.mock('@/components/PressableScale', async () => {
  const { Pressable } = await import('react-native');
  return { PressableScale: Pressable };
});
vi.mock('@/components/AnsariMarkBrass', () => ({ AnsariMarkBrass: () => null }));
const appleMark = vi.hoisted(() => ({ color: null as null | string }));
vi.mock('@/components/BrandMarks', () => ({
  AppleMark: ({ color }: { color: string }) => {
    appleMark.color = color;
    return null;
  },
  GoogleMark: () => null,
}));
const scheme = vi.hoisted(() => ({ value: 'light' as 'light' | 'dark' }));
vi.mock('@/hooks/useScheme', () => ({ useScheme: () => scheme.value }));
// By default the sheet is gone the moment it closes. With `leaving` set it
// stays mounted after closing, as the real `Sheet` does through its exit
// animation, until `exit()` (its `onExited`).
const sheet = vi.hoisted(() => ({ leaving: false, exited: null as null | (() => void) }));
vi.mock('@/components/Sheet', () => ({
  Sheet: ({
    open,
    header,
    children,
    onExited,
  }: {
    open: boolean;
    header: React.ReactNode;
    children: React.ReactNode;
    onExited?: () => void;
  }) => {
    sheet.exited = onExited ?? null;
    return open || sheet.leaving ? (
      <div data-testid="sheet" data-open={String(open)}>
        {header}
        {children}
      </div>
    ) : null;
  },
}));

const auth = vi.hoisted(() => ({
  login: vi.fn(async () => {}),
  confirmEmail: vi.fn(async () => {}),
  register: vi.fn(async () => {}),
  submitProviderToken: vi.fn(async (..._args: unknown[]) => {}),
}));
vi.mock('@/lib/auth/context', () => ({ useAuth: () => auth }));

const apple = vi.hoisted(() => ({
  prepareAppleSignIn: vi.fn(),
  startAppleSignIn: vi.fn(),
}));
vi.mock('@/lib/auth/providers/apple', () => apple);

const google = vi.hoisted(() => ({
  googleSignIn: {} as Record<string, unknown>,
}));
vi.mock('@/lib/auth/providers/google', () => google);

import { AuthSheet } from '@/components/AuthSheet';
import { AuthError } from '@/lib/auth/api';
import { closeAuthSheet, openAuthSheet } from '@/lib/authSheet';

const start = vi.fn(async () => ({ kind: 'token', token: 'native.google', nonce: 'z'.repeat(64) }));

beforeEach(() => {
  google.googleSignIn = { kind: 'promise', start };
  scheme.value = 'light';
  appleMark.color = null;
});

/** The Apple button's fill, outline and label colours, as drawn. */
function appleLook() {
  const button = screen.getByTestId('auth-apple');
  const label = screen.getByText('Continue with Apple');
  const { backgroundColor, borderTopColor } = getComputedStyle(button);
  return { fill: backgroundColor, rim: borderTopColor, ink: getComputedStyle(label).color };
}

const WHITE = 'rgb(255, 255, 255)';
const BLACK = 'rgb(0, 0, 0)';

afterEach(() => {
  act(() => closeAuthSheet());
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

function raise() {
  render(<AuthSheet />);
  act(() => openAuthSheet('login'));
}

function configure(env: Record<string, string>) {
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
}

const ALL = {
  EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID: 'web.apps.googleusercontent.com',
  EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID: 'ios.apps.googleusercontent.com',
  EXPO_PUBLIC_APPLE_SERVICES_ID: 'chat.ansari.web',
  EXPO_PUBLIC_APPLE_SIGN_IN: 'true',
};

const shown = () => ({
  apple: screen.queryByTestId('auth-apple') !== null,
  google: screen.queryByTestId('auth-google') !== null,
  gis: screen.queryByTestId('gis-button') !== null,
});

describe('iOS', () => {
  beforeEach(() => {
    os.value = 'ios';
  });

  it('everything set: Apple, then our own Google button (never the web one)', () => {
    configure(ALL);
    raise();
    expect(shown()).toEqual({ apple: true, google: true, gis: false });
    // Apple leads in the iOS app only (#526).
    expect(
      screen.getByTestId('auth-apple').compareDocumentPosition(screen.getByTestId('auth-google')) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it.each([
    ['light', { fill: WHITE, rim: BLACK, ink: BLACK }],
    ['dark', { fill: WHITE, rim: WHITE, ink: BLACK }],
  ] as const)('the Apple button in the %s theme: white, outlined in black by day only (#526)', (theme, look) => {
    scheme.value = theme;
    configure(ALL);
    raise();
    expect(appleLook()).toEqual(look);
    expect(appleMark.color).toBe('#000000');
  });

  it('by day the Apple button does not share the Log in button’s fill (#526)', () => {
    configure(ALL);
    raise();
    const fill = (id: string) => getComputedStyle(screen.getByTestId(id)).backgroundColor;
    expect(fill('auth-submit')).toMatch(/^rgb\(/);
    expect(fill('auth-apple')).not.toBe(fill('auth-submit'));
  });

  it('Guideline 4.8: without EXPO_PUBLIC_APPLE_SIGN_IN=true, no Google either', () => {
    configure({ ...ALL, EXPO_PUBLIC_APPLE_SIGN_IN: 'false' });
    raise();
    expect(shown()).toEqual({ apple: false, google: false, gis: false });
    expect(screen.queryByTestId('auth-divider')).toBeNull();
  });

  it('Apple without Google is allowed; a blank iOS client id hides Google', () => {
    configure({ ...ALL, EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID: '   ' });
    raise();
    expect(shown()).toEqual({ apple: true, google: false, gis: false });
  });

  it('Google’s button starts the native attempt and posts its token', async () => {
    configure(ALL);
    raise();
    fireEvent.click(screen.getByTestId('auth-google'));
    await waitFor(() => expect(auth.submitProviderToken).toHaveBeenCalledWith('google', { token: 'native.google', nonce: 'z'.repeat(64) }));
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ googleIosClientId: 'ios.apps.googleusercontent.com' }));
  });

  it('Apple’s button starts the native attempt', async () => {
    apple.startAppleSignIn.mockResolvedValueOnce({ kind: 'canceled' });
    configure(ALL);
    raise();
    fireEvent.click(screen.getByTestId('auth-apple'));
    await waitFor(() => expect(apple.startAppleSignIn).toHaveBeenCalledTimes(1));
    expect(auth.submitProviderToken).not.toHaveBeenCalled();
  });
});

describe.each(['ios', 'android'])('the code step on %s (#483)', (platform) => {
  it('takes the place of the buttons, and no box in it is of a fixed height or cuts its text', async () => {
    os.value = platform;
    configure(ALL);
    const unproven = new AuthError('no', 403, 'sign-in', undefined, { key: 'auth:emailNotVerified' }, 'EMAIL_NOT_VERIFIED');
    auth.login.mockRejectedValueOnce(unproven);
    raise();
    fireEvent.change(screen.getByTestId('email-input'), { target: { value: 'a@example.com' } });
    fireEvent.change(screen.getByTestId('password-input'), { target: { value: 'password1' } });
    fireEvent.click(screen.getByTestId('auth-submit'));
    const step = await waitFor(() => screen.getByTestId('auth-code-step'));
    expect(shown()).toEqual({ apple: false, google: false, gis: false });
    // jsdom lays nothing out: these are what would cut a text at the phone's largest size (#589).
    const boxes = [step, ...step.querySelectorAll<HTMLElement>('*')];
    expect(boxes.length).toBeGreaterThan(10);
    for (const box of boxes) {
      const { height, maxHeight, overflow, webkitLineClamp } = getComputedStyle(box) as CSSStyleDeclaration & { webkitLineClamp?: string };
      expect([height, maxHeight].filter((size) => /px$/.test(size))).toEqual([]);
      expect(overflow).not.toBe('hidden');
      expect(webkitLineClamp ?? '').toBe('');
    }
  });
});

describe('Android', () => {
  beforeEach(() => {
    os.value = 'android';
  });

  it('never Apple; Google with the web client id', () => {
    configure(ALL);
    raise();
    expect(shown()).toEqual({ apple: false, google: true, gis: false });
  });

  it('no web client id: no button, no rule', () => {
    configure({ ...ALL, EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID: '' });
    raise();
    expect(shown()).toEqual({ apple: false, google: false, gis: false });
    expect(screen.queryByTestId('auth-divider')).toBeNull();
  });
});
