// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';

// Render through react-native-web: reanimated's animated wrappers are
// stood in for with plain ones, and its animation builders with no-ops.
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
const routerPush = vi.hoisted(() => vi.fn());
vi.mock('expo-router', () => ({ router: { push: routerPush } }));
vi.mock('@/lib/haptics', () => ({ tapHaptic: () => {} }));
// A plain Pressable: the press-scale spring is not what is under test.
vi.mock('@/components/PressableScale', async () => {
  const { Pressable } = await import('react-native');
  return { PressableScale: Pressable };
});
vi.mock('@/components/AnsariMarkBrass', () => ({
  AnsariMarkBrass: () => null,
}));
vi.mock('@/components/BrandMarks', () => ({
  AppleMark: () => null,
  GoogleMark: () => null,
}));
// The sheet's chrome (drag, scrim, focus trap) is `Sheet`'s own concern
// and has nothing to do with what this card offers; stand it in with a
// plain container that is there while `open` and gone once it is not.
vi.mock('@/components/Sheet', () => ({
  Sheet: ({
    open,
    header,
    children,
  }: {
    open: boolean;
    header: React.ReactNode;
    children: React.ReactNode;
  }) =>
    open ? (
      <div data-testid="sheet">
        {header}
        {children}
      </div>
    ) : null,
}));

const login = vi.fn(async () => {});
const register = vi.fn(async () => {});
const submitProviderToken = vi.fn(async () => {});
vi.mock('@/lib/auth/context', () => ({
  useAuth: () => ({ login, register, submitProviderToken }),
}));
// The provider modules are covered by their own suites; here only which
// buttons the card offers on a plain-http page (AuthSheet.providers.test.tsx
// covers the https page and every attempt).
const prepareAppleSignIn = vi.hoisted(() => vi.fn());
vi.mock('@/lib/auth/providers/apple', () => ({
  prepareAppleSignIn,
  startAppleSignIn: vi.fn(),
}));
vi.mock('@/lib/auth/providers/google', () => ({
  googleSignIn: {
    kind: 'rendered',
    Button: () => <div data-testid="gis-button" />,
  },
}));

import { AuthSheet } from '@/components/AuthSheet';
import { closeAuthSheet, openAuthSheet, useAuthSheet } from '@/lib/authSheet';

let mode: ReturnType<typeof useAuthSheet> = null;
function ModeProbe() {
  mode = useAuthSheet();
  return null;
}

afterEach(() => {
  act(() => closeAuthSheet());
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

function raise(face: 'login' | 'register') {
  render(
    <>
      <AuthSheet />
      <ModeProbe />
    </>,
  );
  act(() => openAuthSheet(face));
}

const type = (testID: string, value: string) =>
  fireEvent.change(screen.getByTestId(testID), { target: { value } });

describe('AuthSheet (issue #245)', () => {
  it('opens on the log-in face: email and password, no name fields', () => {
    raise('login');
    expect(screen.getByText('Welcome back')).toBeTruthy();
    expect(screen.getByTestId('email-input')).toBeTruthy();
    expect(screen.getByTestId('password-input')).toBeTruthy();
    expect(screen.queryByTestId('first-name-input')).toBeNull();
  });

  it('the log-in face links to /forgot-password, and following it puts the card away', () => {
    raise('login');
    fireEvent.click(screen.getByTestId('auth-forgot-password'));
    expect(routerPush).toHaveBeenCalledWith('/forgot-password');
    expect(mode).toBeNull();
    expect(screen.queryByTestId('sheet')).toBeNull();
  });

  it('the sign-up face has no forgot-password link', () => {
    raise('register');
    expect(screen.queryByTestId('auth-forgot-password')).toBeNull();
  });

  it('turns to sign-up in place, keeping what was typed', () => {
    raise('login');
    type('email-input', 'reader@example.com');
    fireEvent.click(screen.getByTestId('auth-switch'));
    expect(mode).toBe('register');
    expect(screen.getByTestId('sheet')).toBeTruthy();
    expect(screen.getByText('Create your account')).toBeTruthy();
    expect(screen.getByTestId('first-name-input')).toBeTruthy();
    expect((screen.getByTestId('email-input') as HTMLInputElement).value).toBe(
      'reader@example.com',
    );
  });

  it('with no provider configured: no provider button and no divider', () => {
    raise('login');
    expect(screen.queryByTestId('auth-apple')).toBeNull();
    expect(screen.queryByTestId('auth-google')).toBeNull();
    expect(screen.queryByTestId('gis-button')).toBeNull();
    expect(screen.queryByTestId('auth-divider')).toBeNull();
    expect(screen.queryByText('or continue with email')).toBeNull();
    expect(screen.getByTestId('email-input')).toBeTruthy();
  });

  it('on a plain-http page Apple is not offered, even when configured; Google is', () => {
    expect(window.location.protocol).toBe('http:');
    vi.stubEnv('EXPO_PUBLIC_APPLE_SERVICES_ID', 'chat.ansari.web');
    vi.stubEnv('EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID', 'web.apps.googleusercontent.com');
    raise('login');
    expect(screen.queryByTestId('auth-apple')).toBeNull();
    expect(prepareAppleSignIn).not.toHaveBeenCalled();
    expect(screen.getByTestId('gis-button')).toBeTruthy();
    expect(screen.getByText('or continue with email')).toBeTruthy();
  });

  it('asks for both fields before trying', () => {
    raise('login');
    fireEvent.click(screen.getByTestId('auth-submit'));
    expect(screen.getByTestId('auth-error').textContent).toBe(
      'Enter your email and password.',
    );
    expect(login).not.toHaveBeenCalled();
  });

  it('holds a short password on sign-up', () => {
    raise('register');
    type('email-input', 'reader@example.com');
    type('password-input', 'short');
    fireEvent.click(screen.getByTestId('auth-submit'));
    expect(screen.getByTestId('auth-error').textContent).toBe(
      'Password must be at least 8 characters.',
    );
    expect(register).not.toHaveBeenCalled();
  });

  it('logs in and puts the sheet away', async () => {
    raise('login');
    type('email-input', '  reader@example.com ');
    type('password-input', 'hunter22');
    fireEvent.click(screen.getByTestId('auth-submit'));
    await waitFor(() => expect(mode).toBeNull());
    expect(login).toHaveBeenCalledWith('reader@example.com', 'hunter22');
  });

  it('keeps the sheet up and says why when sign-in fails', async () => {
    login.mockRejectedValueOnce(new Error('Invalid email or password.'));
    raise('login');
    type('email-input', 'reader@example.com');
    type('password-input', 'wrong-one');
    fireEvent.click(screen.getByTestId('auth-submit'));
    await waitFor(() =>
      expect(screen.getByTestId('auth-error').textContent).toBe(
        'Invalid email or password.',
      ),
    );
    expect(mode).toBe('login');
  });

  it('a late success from a closed card leaves the one opened since (#535)', async () => {
    let land!: () => void;
    login.mockImplementationOnce(() => new Promise<void>((resolve) => (land = resolve)));
    raise('login');
    type('email-input', 'a@example.com');
    type('password-input', 'password1');
    fireEvent.click(screen.getByTestId('auth-submit'));
    act(() => closeAuthSheet());
    act(() => openAuthSheet('register'));
    await act(async () => land());
    expect(mode).toBe('register');
  });

  it('a log-in that resolves closes its card and shows no error, whoever is signed in then (#535)', async () => {
    // A beaten one resolves too, and nobody is signed in here. The race with a
    // log-out is held by the LOG_OUT rows of `lib/auth/last-started.test.tsx`.
    login.mockResolvedValueOnce(undefined);
    raise('login');
    type('email-input', 'a@example.com');
    type('password-input', 'password1');
    await act(async () => void fireEvent.click(screen.getByTestId('auth-submit')));
    expect(mode).toBeNull();
    expect(screen.queryByTestId('auth-error')).toBeNull();
  });

  it('offers no guest: the app is open without an account (#484)', () => {
    raise('login');
    expect(screen.queryByTestId('auth-guest')).toBeNull();
    expect(document.body.textContent).not.toMatch(/guest/i);
  });

  it('closes from its own close control', () => {
    raise('login');
    fireEvent.click(screen.getByLabelText('Close'));
    expect(mode).toBeNull();
  });
});
