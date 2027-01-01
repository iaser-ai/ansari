// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

/**
 * The code step of the sign-in card (#483). The auth context is stood in for;
 * what it does with a code is `lib/auth/code-sequence.test.tsx`. The set-up
 * mirrors AuthSheet.native.test.tsx.
 */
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
vi.mock('@/components/PressableScale', async () => {
  const { Pressable } = await import('react-native');
  return { PressableScale: Pressable };
});
vi.mock('@/components/AnsariMarkBrass', () => ({ AnsariMarkBrass: () => null }));
vi.mock('@/components/BrandMarks', () => ({ AppleMark: () => null, GoogleMark: () => null }));
const browser = vi.hoisted(() => ({ touch: false }));
vi.mock('@/lib/web', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/web')>()),
  get touchBrowser() {
    return browser.touch;
  },
}));
// With `leaving` set the sheet stays mounted after closing, as the real one does
// through its exit, until `exited()`.
const sheet = vi.hoisted(() => ({ leaving: false, label: '', exited: () => {} }));
vi.mock('@/components/Sheet', () => ({
  Sheet: (props: {
    open: boolean;
    header: React.ReactNode;
    children: React.ReactNode;
    accessibilityLabel: string;
    onExited: () => void;
  }) => {
    sheet.exited = props.onExited;
    sheet.label = props.accessibilityLabel;
    return props.open || sheet.leaving ? (
      <div data-testid="sheet">
        {props.header}
        {props.children}
      </div>
    ) : null;
  },
}));
const auth = vi.hoisted(() => ({
  login: vi.fn(async (..._args: unknown[]) => {}),
  register: vi.fn(async (..._args: unknown[]) => {}),
  confirmEmail: vi.fn(async (..._args: unknown[]) => {}),
  submitProviderToken: vi.fn(async () => {}),
}));
vi.mock('@/lib/auth/context', () => ({ useAuth: () => auth }));
vi.mock('@/lib/auth/providers/apple', () => ({ prepareAppleSignIn: vi.fn(), startAppleSignIn: vi.fn() }));
vi.mock('@/lib/auth/providers/google', () => ({
  googleSignIn: { kind: 'rendered', Button: () => <div data-testid="gis-button" /> },
}));

import { AuthSheet } from '@/components/AuthSheet';
import { AuthError, type AuthEndpoint } from '@/lib/auth/api';
import { StorageUnavailableError } from '@/lib/auth/errors';
import { closeAuthSheet, isAuthSheetOpen, openAuthSheet } from '@/lib/authSheet';

const EMAIL = 'amina@example.com';
const PASSWORD = 'Strong-pass-123!';

const unproven = (endpoint: AuthEndpoint = 'sign-in') =>
  new AuthError('unproven', 403, endpoint, undefined, { key: 'auth:emailNotVerified' }, 'EMAIL_NOT_VERIFIED');
const refusal = (status: number, key: 'auth:codeInvalid' | 'auth:codeExpired' | 'auth:codeTooManyTries' | 'auth:tooMany' | 'auth:unavailable' | 'auth:unreachable', code?: string) =>
  new AuthError(key, status, 'verify-email', undefined, { key }, code);

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  act(() => closeAuthSheet());
  cleanup();
  Object.assign(sheet, { leaving: false });
  browser.touch = false;
  vi.useRealTimers();
  vi.unstubAllEnvs();
  // `clearAllMocks` keeps answers that were queued and never asked for.
  for (const call of Object.values(auth)) call.mockReset().mockResolvedValue(undefined);
  routerPush.mockClear();
});

const type = (testID: string, value: string) => fireEvent.change(screen.getByTestId(testID), { target: { value } });
const tap = (testID: string) => act(async () => void fireEvent.click(screen.getByTestId(testID)));
const pass = (seconds: number) => act(async () => void (await vi.advanceTimersByTimeAsync(seconds * 1000)));
const text = (testID: string) => screen.getByTestId(testID).textContent;
const codeField = () => screen.getByTestId('code-input') as HTMLInputElement;
const offDisabled = (testID: string) => screen.getByTestId(testID).getAttribute('aria-disabled') === 'true';

/** Opens the card and gets to the step from one of its faces. */
async function reachStep(face: 'login' | 'register' = 'register') {
  auth[face].mockRejectedValueOnce(unproven(face === 'login' ? 'sign-in' : 'sign-up'));
  render(<AuthSheet />);
  act(() => openAuthSheet(face));
  type('email-input', EMAIL);
  type('password-input', PASSWORD);
  await tap('auth-submit');
  expect(screen.getByTestId('auth-code-step')).toBeTruthy();
  auth.login.mockClear();
}

/** An answer that comes when the test says so. */
function held(call: 'login' | 'confirmEmail') {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  auth[call].mockImplementationOnce(
    () =>
      new Promise<void>((yes, no) => {
        resolve = yes;
        reject = no;
      }),
  );
  return { resolve: () => act(async () => resolve()), reject: (error: unknown) => act(async () => reject(error)) };
}
const signalOf = (call: 'login' | 'confirmEmail') => auth[call].mock.calls[0]!.at(-1) as AbortSignal;

describe('reaching the step', () => {
  it('from a sign-up: the address, one field, Forgot password, and nothing of the form', async () => {
    vi.stubEnv('EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID', 'web.apps.googleusercontent.com');
    await reachStep('register');
    expect(screen.getByText('Confirm your email')).toBeTruthy();
    expect(sheet.label).toBe('Confirm your email');
    expect(text('auth-code-intro')).toBe(`Enter the six-digit code from our email to ${EMAIL}.`);
    expect(screen.getByTestId('auth-code-forgot-password')).toBeTruthy();
    for (const gone of ['email-input', 'password-input', 'auth-submit', 'auth-switch', 'gis-button', 'auth-divider', 'auth-error'])
      expect(screen.queryByTestId(gone)).toBeNull();
    expect(screen.queryByText(/Keep your questions/)).toBeNull();
  });

  it('from a log-in: a line says why', async () => {
    await reachStep('login');
    expect(text('auth-code-intro')).toBe(
      `Ansari now confirms email addresses. Enter the six-digit code from our email to ${EMAIL}.`,
    );
  });

  it.each([
    ['a mouse', false],
    ['touch', true],
  ])('the field on a page read with %s', async (_with, touch) => {
    browser.touch = touch;
    await reachStep();
    expect(document.activeElement === codeField()).toBe(!touch);
    expect(codeField().getAttribute('autocomplete')).toBe('one-time-code');
    expect(codeField().getAttribute('inputmode')).toBe('numeric');
  });

  it('a refused log-in of another kind stays on the form', async () => {
    auth.login.mockRejectedValueOnce(new AuthError('no', 401, 'sign-in', undefined, undefined, 'INVALID_EMAIL_OR_PASSWORD'));
    render(<AuthSheet />);
    act(() => openAuthSheet('login'));
    type('email-input', EMAIL);
    type('password-input', PASSWORD);
    await tap('auth-submit');
    expect(screen.queryByTestId('auth-code-step')).toBeNull();
    expect(text('auth-error')).toBe('no');
  });
});

describe('the code', () => {
  it('the right one signs in and puts the card away', async () => {
    await reachStep();
    type('code-input', '123 456');
    expect(codeField().value).toBe('123456');
    expect(auth.confirmEmail).not.toHaveBeenCalled();
    await tap('auth-code-submit');
    expect(auth.confirmEmail).toHaveBeenCalledWith(EMAIL, PASSWORD, '123456', expect.any(AbortSignal));
    expect(isAuthSheetOpen()).toBe(false);
  });

  it('Enter sends it', async () => {
    await reachStep();
    type('code-input', '123456');
    await act(async () => void fireEvent.keyDown(codeField(), { key: 'Enter' }));
    expect(auth.confirmEmail).toHaveBeenCalledTimes(1);
  });

  it('a short one is not sent', async () => {
    await reachStep();
    type('code-input', '12345');
    await tap('auth-code-submit');
    expect(text('auth-code-error')).toBe('Enter all six digits of the code.');
    expect(auth.confirmEmail).not.toHaveBeenCalled();
  });

  it('takes Arabic digits, and runs left to right once typed', async () => {
    await reachStep();
    type('code-input', '١٢٣٤٥٦');
    expect(codeField().value).toBe('123456');
    expect(codeField().getAttribute('dir')).toBe('ltr');
  });

  it.each([
    ['INVALID_OTP', refusal(400, 'auth:codeInvalid', 'INVALID_OTP'), /isn't right/],
    ['OTP_EXPIRED', refusal(400, 'auth:codeExpired', 'OTP_EXPIRED'), /has expired/],
    ['TOO_MANY_ATTEMPTS', refusal(403, 'auth:codeTooManyTries', 'TOO_MANY_ATTEMPTS'), /Too many wrong codes/],
    ['a 429', refusal(429, 'auth:tooMany'), /wait a minute/],
    ['a 503', refusal(503, 'auth:unavailable'), /unavailable/],
    ['no answer', refusal(0, 'auth:unreachable'), /Couldn't reach/],
  ])('refused with %s: says so, asks for a code still, and Forgot password leads on', async (_what, error, says) => {
    await reachStep();
    auth.confirmEmail.mockRejectedValueOnce(error);
    type('code-input', '000000');
    await tap('auth-code-submit');
    expect(text('auth-code-error')).toMatch(says);
    expect(codeField().value).toBe('000000');
    expect(isAuthSheetOpen()).toBe(true);
    await tap('auth-code-forgot-password');
    expect(routerPush).toHaveBeenCalledWith('/forgot-password');
    expect(isAuthSheetOpen()).toBe(false);
  });

  it('one request at a time, and every other control waits', async () => {
    await reachStep();
    await pass(60);
    const answer = held('confirmEmail');
    type('code-input', '123456');
    // Both in one frame, before anything is drawn again.
    act(() => {
      fireEvent.click(screen.getByTestId('auth-code-submit'));
      fireEvent.click(screen.getByTestId('auth-code-submit'));
      fireEvent.click(screen.getByTestId('auth-code-resend'));
      fireEvent.click(screen.getByTestId('auth-code-back'));
      fireEvent.click(screen.getByTestId('auth-code-forgot-password'));
    });
    expect(auth.confirmEmail).toHaveBeenCalledTimes(1);
    expect(auth.login).not.toHaveBeenCalled();
    expect(routerPush).not.toHaveBeenCalled();
    expect(screen.getByTestId('auth-code-step')).toBeTruthy();
    for (const control of ['auth-code-submit', 'auth-code-resend', 'auth-code-back', 'auth-code-forgot-password'])
      expect(offDisabled(control)).toBe(true);
    await answer.reject(refusal(400, 'auth:codeInvalid', 'INVALID_OTP'));
    for (const control of ['auth-code-submit', 'auth-code-resend', 'auth-code-back', 'auth-code-forgot-password'])
      expect(offDisabled(control)).toBe(false);
  });
});

describe('a code accepted, and the log-in after it failed', () => {
  it.each([
    ['the log-in', new AuthError('x', 503, 'sign-in', undefined, { key: 'auth:unavailable' }), /unavailable/],
    ['the first token', new AuthError('x', 0, 'token', undefined, { key: 'auth:unreachable' }), /Couldn't reach/],
    ['saving the session', new StorageUnavailableError(), /./],
  ])('at %s: says so, and the button only logs in', async (_where, error, says) => {
    await reachStep();
    auth.confirmEmail.mockRejectedValueOnce(error);
    type('code-input', '123456');
    await tap('auth-code-submit');
    expect(text('auth-code-intro')).toBe('Your email address is confirmed. Log in to continue.');
    expect(text('auth-code-error')).toMatch(says);
    expect(screen.queryByTestId('code-input')).toBeNull();
    expect(screen.queryByTestId('auth-code-resend')).toBeNull();
    expect(text('auth-code-submit')).toBe('Log in');

    await tap('auth-code-submit');
    expect(auth.confirmEmail).toHaveBeenCalledTimes(1);
    expect(auth.login).toHaveBeenCalledWith(EMAIL, PASSWORD, expect.any(AbortSignal));
    expect(isAuthSheetOpen()).toBe(false);
  });

  it('a log-in tapped there that wants a code again gives the field back', async () => {
    await reachStep();
    auth.confirmEmail.mockRejectedValueOnce(new AuthError('x', 503, 'sign-in', undefined, { key: 'auth:unavailable' }));
    type('code-input', '123456');
    await tap('auth-code-submit');
    auth.login.mockRejectedValueOnce(unproven());
    await tap('auth-code-submit');
    expect(codeField().value).toBe('');
    expect(text('auth-code-submit')).toBe('Confirm');
  });

  it('a log-in that wants a code after all gives the field back', async () => {
    await reachStep();
    auth.confirmEmail.mockRejectedValueOnce(unproven());
    type('code-input', '123456');
    await tap('auth-code-submit');
    expect(codeField().value).toBe('');
    expect(text('auth-code-note')).toMatch(/newest email/);
    expect(text('auth-code-resend')).toBe('Send a new code in 1:00');
  });
});

describe('a new code', () => {
  it('can be asked for a minute after the last one', async () => {
    await reachStep();
    expect(text('auth-code-resend')).toBe('Send a new code in 1:00');
    await pass(1);
    expect(text('auth-code-resend')).toBe('Send a new code in 0:59');
    await pass(58);
    expect(text('auth-code-resend')).toBe('Send a new code in 0:01');
    await tap('auth-code-resend');
    expect(auth.login).not.toHaveBeenCalled();
    await pass(1);
    expect(text('auth-code-resend')).toBe('Send a new code');

    auth.login.mockRejectedValueOnce(unproven());
    type('code-input', '111111');
    await tap('auth-code-resend');
    expect(auth.login).toHaveBeenCalledWith(EMAIL, PASSWORD, expect.any(AbortSignal));
    expect(text('auth-code-note')).toBe('We asked for a new code. Use the one in the newest email.');
    expect(codeField().value).toBe('');
    expect(text('auth-code-resend')).toBe('Send a new code in 1:00');
    await pass(60);
    expect(text('auth-code-resend')).toBe('Send a new code');

    // The line about it goes when the next thing is tried.
    held('confirmEmail');
    type('code-input', '222222');
    await tap('auth-code-submit');
    expect(screen.queryByTestId('auth-code-note')).toBeNull();
  });

  it('the wait goes by the clock, not by timers a phone stops', async () => {
    await reachStep();
    vi.setSystemTime(Date.now() + 45_000);
    await pass(1);
    expect(text('auth-code-resend')).toBe('Send a new code in 0:14');
  });

  it('a log-in that succeeds just signs in: another device confirmed the address', async () => {
    await reachStep();
    await pass(60);
    await tap('auth-code-resend');
    expect(isAuthSheetOpen()).toBe(false);
  });

  it('a failed one says why, never that the address is confirmed, and can be tried again', async () => {
    await reachStep();
    await pass(60);
    auth.login.mockRejectedValueOnce(new AuthError('x', 0, 'sign-in', undefined, { key: 'auth:unreachable' }));
    await tap('auth-code-resend');
    expect(text('auth-code-error')).toMatch(/Couldn't reach/);
    expect(screen.queryByTestId('auth-code-note')).toBeNull();
    expect(codeField()).toBeTruthy();
    expect(text('auth-code-resend')).toBe('Send a new code');
  });
});

describe('leaving', () => {
  it('"Use another email address" goes back to the form as it was filled in', async () => {
    await reachStep('register');
    await tap('auth-code-back');
    expect((screen.getByTestId('email-input') as HTMLInputElement).value).toBe(EMAIL);
    expect(screen.getByText('Create your account')).toBeTruthy();
    expect(screen.queryByTestId('auth-error')).toBeNull();
    expect(offDisabled('auth-submit')).toBe(false);
  });

  it.each(['confirmEmail', 'login'] as const)('closing gives up a %s on its way', async (call) => {
    await reachStep();
    await pass(60);
    const answer = held(call);
    type('code-input', '123456');
    await tap(call === 'login' ? 'auth-code-resend' : 'auth-code-submit');
    expect(signalOf(call).aborted).toBe(false);
    await tap('auth-close');
    expect(signalOf(call).aborted).toBe(true);
    // The next card is not closed by the old one's answer.
    act(() => openAuthSheet('login'));
    await answer.resolve();
    expect(isAuthSheetOpen()).toBe(true);
    expect(screen.queryByTestId('auth-code-step')).toBeNull();
  });

  it('taking the app away gives it up too', async () => {
    await reachStep();
    held('confirmEmail');
    type('code-input', '123456');
    await tap('auth-code-submit');
    cleanup();
    expect(signalOf('confirmEmail').aborted).toBe(true);
  });

  it('a card that is leaving shows the step still, and starts nothing', async () => {
    sheet.leaving = true;
    await reachStep();
    await pass(60);
    type('code-input', '123456');
    await tap('auth-close');
    expect(screen.getByTestId('auth-code-step')).toBeTruthy();
    await tap('auth-code-submit');
    await tap('auth-code-resend');
    expect(auth.confirmEmail).not.toHaveBeenCalled();
    expect(auth.login).not.toHaveBeenCalled();
  });

  it.each([
    ['before it has gone', false],
    ['once it has gone', true],
  ])('opened again %s, the card starts at the form', async (_when, gone) => {
    sheet.leaving = true;
    await reachStep();
    await tap('auth-close');
    if (gone) act(() => sheet.exited());
    act(() => openAuthSheet('login'));
    expect(screen.queryByTestId('auth-code-step')).toBeNull();
    expect(screen.getByText('Welcome back')).toBeTruthy();
    expect((screen.getByTestId('password-input') as HTMLInputElement).value).toBe(gone ? '' : PASSWORD);
  });

  it('an unproven answer for a card that was closed opens no step', async () => {
    const answer = held('login');
    render(<AuthSheet />);
    act(() => openAuthSheet('login'));
    type('email-input', EMAIL);
    type('password-input', PASSWORD);
    await tap('auth-submit');
    act(() => closeAuthSheet());
    act(() => openAuthSheet('login'));
    await answer.reject(unproven());
    expect(screen.queryByTestId('auth-code-step')).toBeNull();
  });
});
