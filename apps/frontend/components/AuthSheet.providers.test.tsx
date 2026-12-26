// @vitest-environment jsdom
// @vitest-environment-options {"url": "https://ansari.test/"}
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

/**
 * The sign-in card's provider buttons on an https web page (#466, spec
 * sections 4 and 5): which render, the busy state, the copy for every
 * failure, closing on success, and the late-result rule. The provider
 * modules are stood in for at their boundary; their own suites cover them.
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
  register: vi.fn(async () => {}),
  submitProviderToken: vi.fn(async (..._args: unknown[]) => {}),
}));
vi.mock('@/lib/auth/context', () => ({ useAuth: () => auth }));

const apple = vi.hoisted(() => ({
  prepareAppleSignIn: vi.fn(),
  startAppleSignIn: vi.fn(),
}));
vi.mock('@/lib/auth/providers/apple', () => apple);

type GisProps = import('@/lib/auth/providers/types').GoogleRenderedButtonProps;
const gis = vi.hoisted(() => ({ props: null as null | GisProps }));
const google = vi.hoisted(() => ({
  googleSignIn: {} as Record<string, unknown>,
}));
vi.mock('@/lib/auth/providers/google', () => google);

const gisMounts = vi.hoisted(() => ({ count: 0 }));
function FakeGisButton(props: GisProps) {
  gis.props = props;
  React.useEffect(() => {
    gisMounts.count += 1;
  }, []);
  return <div data-testid="gis-button" data-disabled={String(props.disabled)} />;
}

import { AuthError } from '@/lib/auth/api';
import { StorageUnavailableError } from '@/lib/auth/errors';
import { AuthSheet } from '@/components/AuthSheet';
import { WEB_BUTTON_HEIGHT, WEB_BUTTONS_MAX_WIDTH, WEB_LABEL_SIZE } from '@/lib/auth/providers/web-button';
import { WAIT_LIMIT_MS } from '@/lib/auth/providers/window-return';
import { closeAuthSheet, openAuthSheet, useAuthSheet } from '@/lib/authSheet';

let mode: ReturnType<typeof useAuthSheet> = null;
function ModeProbe() {
  mode = useAuthSheet();
  return null;
}

/** A promise settled by hand. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const TOKEN = { kind: 'token' as const, token: 'apple.id.token', nonce: 'n'.repeat(64) };
const REFUSED_APPLE = "Couldn't sign in with Apple. Use your email below.";
const UNREACHABLE = "Couldn't reach Ansari. Check your connection and try again.";

function configure({ apple: withApple = true, google: withGoogle = true } = {}) {
  if (withApple) vi.stubEnv('EXPO_PUBLIC_APPLE_SERVICES_ID', ' chat.ansari.web ');
  if (withGoogle) vi.stubEnv('EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID', ' web.apps.googleusercontent.com ');
}

function mountSheet() {
  return render(
    <>
      <AuthSheet />
      <ModeProbe />
    </>,
  );
}

function raise(face: 'login' | 'register' = 'login') {
  mountSheet();
  act(() => openAuthSheet(face));
}

const note = () => screen.queryByTestId('auth-provider-note')?.textContent ?? null;

/** Every control other than the providers and Close. */
function otherControls(): HTMLElement[] {
  return ['auth-submit', 'auth-switch', 'auth-forgot-password'].map((id) =>
    screen.getByTestId(id),
  );
}

const isDisabled = (element: HTMLElement) =>
  element.getAttribute('aria-disabled') === 'true' || (element as HTMLInputElement).disabled === true;

beforeEach(() => {
  google.googleSignIn = { kind: 'rendered', Button: FakeGisButton };
  gis.props = null;
  gisMounts.count = 0;
  sheet.leaving = false;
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
  // Clearing keeps an unused `…Once` answer, which would reach the next test.
  apple.startAppleSignIn.mockReset();
  vi.unstubAllEnvs();
});

describe('which buttons render on the web', () => {
  it('both configured: Google’s own rendered button first, then Apple, then the rule and email (#526)', () => {
    configure();
    raise();
    const appleButton = screen.getByTestId('auth-apple');
    const gisButton = screen.getByTestId('gis-button');
    const email = screen.getByTestId('email-input');
    const follows = Node.DOCUMENT_POSITION_FOLLOWING;
    expect(gisButton.compareDocumentPosition(appleButton) & follows).toBeTruthy();
    expect(appleButton.compareDocumentPosition(email) & follows).toBeTruthy();
    expect(screen.queryByTestId('auth-google')).toBeNull();
    expect(screen.getByText('or continue with email')).toBeTruthy();
    expect(gis.props?.clientId).toBe('web.apps.googleusercontent.com');
  });

  it.each([
    ['light', { fill: WHITE, rim: BLACK, ink: BLACK }],
    ['dark', { fill: WHITE, rim: WHITE, ink: BLACK }],
  ] as const)('the Apple button in the %s theme: white, outlined in black by day only (#526)', (theme, look) => {
    scheme.value = theme;
    configure();
    raise();
    expect(appleLook()).toEqual(look);
    expect(appleMark.color).toBe('#000000');
  });

  it('Apple and the submit button share one height and one width on the web (#532)', () => {
    configure();
    raise();
    const height = (id: string) => getComputedStyle(screen.getByTestId(id)).minHeight;
    expect(height('auth-apple')).toBe(`${WEB_BUTTON_HEIGHT}px`);
    expect(height('auth-submit')).toBe(`${WEB_BUTTON_HEIGHT}px`);
    // Everything in the card's body stops at the widest button Google draws.
    let body: HTMLElement | null = screen.getByTestId('auth-submit');
    while (body && getComputedStyle(body).maxWidth !== `${WEB_BUTTONS_MAX_WIDTH}px`) body = body.parentElement;
    expect(body?.contains(screen.getByTestId('auth-apple'))).toBe(true);
    expect(body?.contains(screen.getByTestId('gis-button'))).toBe(true);
  });

  // What react-native-web's own class for a style declares; jsdom resolves
  // neither `gap` nor a font size over the text's default.
  const declared = (element: Element | null, name: 'gap' | 'fontSize') => {
    const own = element && [...element.classList].find((entry) => entry.startsWith(`r-${name}-`));
    if (!own) return null;
    for (const sheet of Array.from(document.styleSheets))
      for (const rule of Array.from(sheet.cssRules))
        if (rule.cssText.includes(`.${own}`))
          return /(?:gap|font-size):\s*([\d.]+px)/.exec(rule.cssText)?.[1] ?? null;
    return null;
  };

  it('the gap between the provider buttons is the gap between the fields (#532)', () => {
    configure();
    raise();
    // The nearest box that holds both and sets a gap.
    const gap = (one: string, other: string) => {
      let box: HTMLElement | null = screen.getByTestId(one);
      while (box && !(box.contains(screen.getByTestId(other)) && declared(box, 'gap'))) box = box.parentElement;
      return declared(box, 'gap');
    };
    expect(gap('email-input', 'password-input')).toMatch(/^[1-9]\d*px$/);
    expect(gap('gis-button', 'auth-apple')).toBe(gap('email-input', 'password-input'));
  });

  it('Apple’s label and the submit label are one size on the web, on both faces (#532)', () => {
    configure();
    raise();
    const size = (id: string) => declared(within(screen.getByTestId(id)).getByText(/./), 'fontSize');
    expect(size('auth-apple')).toBe(`${WEB_LABEL_SIZE}px`);
    expect(size('auth-submit')).toBe(`${WEB_LABEL_SIZE}px`);
    fireEvent.click(screen.getByTestId('auth-switch'));
    expect(screen.getByTestId('auth-submit').textContent).toBe('Create account');
    expect(size('auth-submit')).toBe(`${WEB_LABEL_SIZE}px`);
  });

  it('by day the Apple button does not share the Log in button’s fill (#526)', () => {
    configure();
    raise();
    const fill = (id: string) => getComputedStyle(screen.getByTestId(id)).backgroundColor;
    expect(fill('auth-submit')).toMatch(/^rgb\(/);
    expect(fill('auth-apple')).not.toBe(fill('auth-submit'));
  });

  it('Apple only', () => {
    configure({ google: false });
    raise();
    expect(screen.getByTestId('auth-apple')).toBeTruthy();
    expect(screen.queryByTestId('gis-button')).toBeNull();
  });

  it('Google only', () => {
    configure({ apple: false });
    raise();
    expect(screen.queryByTestId('auth-apple')).toBeNull();
    expect(screen.getByTestId('gis-button')).toBeTruthy();
  });

  it('blank ids count as unset: no button, no rule', () => {
    vi.stubEnv('EXPO_PUBLIC_APPLE_SERVICES_ID', '   ');
    vi.stubEnv('EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID', '');
    raise();
    expect(screen.queryByTestId('auth-apple')).toBeNull();
    expect(screen.queryByTestId('gis-button')).toBeNull();
    expect(screen.queryByTestId('auth-divider')).toBeNull();
  });

  it('Apple JS is requested when the card opens, not before', () => {
    configure();
    mountSheet();
    expect(apple.prepareAppleSignIn).not.toHaveBeenCalled();
    act(() => openAuthSheet('login'));
    expect(apple.prepareAppleSignIn).toHaveBeenCalledTimes(1);
  });
});

describe('Apple (promise-shaped)', () => {
  beforeEach(() => configure());

  it('a token is posted as is, and the card closes on the session', async () => {
    apple.startAppleSignIn.mockResolvedValueOnce({ ...TOKEN, user: { name: { firstName: 'Amina' } } });
    raise();
    fireEvent.click(screen.getByTestId('auth-apple'));
    await waitFor(() => expect(mode).toBeNull());
    expect(auth.submitProviderToken).toHaveBeenCalledTimes(1);
    expect(auth.submitProviderToken).toHaveBeenCalledWith('apple', {
      token: TOKEN.token,
      nonce: TOKEN.nonce,
      user: { name: { firstName: 'Amina' } },
    });
    expect(apple.startAppleSignIn.mock.calls[0]?.[0]).toMatchObject({ appleServicesId: 'chat.ansari.web' });
  });

  it('a cancel shows nothing and frees the card', async () => {
    apple.startAppleSignIn.mockResolvedValueOnce({ kind: 'canceled' });
    raise();
    fireEvent.click(screen.getByTestId('auth-apple'));
    await waitFor(() => expect(isDisabled(screen.getByTestId('auth-submit'))).toBe(false));
    expect(note()).toBeNull();
    expect(auth.submitProviderToken).not.toHaveBeenCalled();
    expect(mode).toBe('login');
  });

  it('unavailable shows section 3’s line, and email stays usable', async () => {
    apple.startAppleSignIn.mockResolvedValueOnce({ kind: 'unavailable' });
    raise();
    fireEvent.click(screen.getByTestId('auth-apple'));
    await waitFor(() =>
      expect(note()).toBe("Sign in with Apple isn't available right now. Use your email below."),
    );
    expect(isDisabled(screen.getByTestId('auth-submit'))).toBe(false);
    expect(auth.submitProviderToken).not.toHaveBeenCalled();
  });

  it.each([
    ['the client’s section 1 copy', new AuthError(REFUSED_APPLE, 401, 'sign-in-social'), REFUSED_APPLE],
    ['a 429 from the first /token', new AuthError('server text', 429, 'token'), 'Too many attempts. Please wait a minute and try again.'],
    ['any other /token failure, never its server text', new AuthError('Session gone, says the server', 401, 'token'), UNREACHABLE],
    ['a thrown library error, never its text', new Error('NativeModule exploded: cancel'), UNREACHABLE],
  ])('a failed post shows %s, and the card stays up', async (_label, error, copy) => {
    apple.startAppleSignIn.mockResolvedValueOnce(TOKEN);
    auth.submitProviderToken.mockRejectedValueOnce(error);
    raise();
    fireEvent.click(screen.getByTestId('auth-apple'));
    await waitFor(() => expect(note()).toBe(copy));
    expect(mode).toBe('login');
    expect(isDisabled(screen.getByTestId('auth-submit'))).toBe(false);
  });

  it('storage that cannot be used says so, and not that Ansari could not be reached (#535)', async () => {
    apple.startAppleSignIn.mockResolvedValueOnce(TOKEN);
    auth.submitProviderToken.mockRejectedValueOnce(new StorageUnavailableError());
    raise();
    fireEvent.click(screen.getByTestId('auth-apple'));
    await waitFor(() => expect(note()).toBe('Local storage is unavailable; the session cannot be saved.'));
    expect(isDisabled(screen.getByTestId('auth-submit'))).toBe(false);
  });

  it('a new attempt clears the last one’s copy', async () => {
    apple.startAppleSignIn.mockResolvedValueOnce({ kind: 'unavailable' });
    raise();
    fireEvent.click(screen.getByTestId('auth-apple'));
    await waitFor(() => expect(note()).not.toBeNull());
    // react-native-web enables the button again in an effect, just after the
    // note is drawn: a click before that is lost.
    await act(async () => {});
    const pending = deferred<unknown>();
    apple.startAppleSignIn.mockReturnValueOnce(pending.promise);
    fireEvent.click(screen.getByTestId('auth-apple'));
    expect(note()).toBeNull();
    await act(async () => pending.resolve({ kind: 'canceled' }));
  });
});

describe('the busy state', () => {
  beforeEach(() => configure());

  it('while Apple is in flight every other control is disabled, Close excepted, and a second tap starts nothing', async () => {
    const pending = deferred<unknown>();
    apple.startAppleSignIn.mockReturnValueOnce(pending.promise);
    raise();
    fireEvent.click(screen.getByTestId('auth-apple'));
    for (const control of otherControls()) expect(isDisabled(control)).toBe(true);
    expect((screen.getByTestId('email-input') as HTMLInputElement).readOnly).toBe(true);
    expect((screen.getByTestId('password-input') as HTMLInputElement).readOnly).toBe(true);
    expect(gis.props?.disabled).toBe(true);
    expect(isDisabled(screen.getByLabelText('Close'))).toBe(false);

    fireEvent.click(screen.getByTestId('auth-apple'));
    fireEvent.click(screen.getByTestId('auth-submit'));
    act(() => gis.props?.onCredential({ token: 'g', nonce: 'm'.repeat(64) }));
    expect(apple.startAppleSignIn).toHaveBeenCalledTimes(1);
    expect(auth.login).not.toHaveBeenCalled();
    expect(auth.submitProviderToken).not.toHaveBeenCalled();

    await act(async () => pending.resolve({ kind: 'canceled' }));
    for (const control of otherControls()) expect(isDisabled(control)).toBe(false);
    expect(gis.props?.disabled).toBe(false);
  });

  it('an email sign-in in flight disables the provider buttons too', async () => {
    const pending = deferred<void>();
    auth.login.mockReturnValueOnce(pending.promise);
    raise();
    fireEvent.change(screen.getByTestId('email-input'), { target: { value: 'a@example.com' } });
    fireEvent.change(screen.getByTestId('password-input'), { target: { value: 'hunter22' } });
    fireEvent.click(screen.getByTestId('auth-submit'));
    expect(isDisabled(screen.getByTestId('auth-apple'))).toBe(true);
    expect(gis.props?.disabled).toBe(true);
    fireEvent.click(screen.getByTestId('auth-apple'));
    expect(apple.startAppleSignIn).not.toHaveBeenCalled();
    await act(async () => pending.resolve());
  });
});

describe('Google on the web (callback-shaped)', () => {
  beforeEach(() => configure());

  it('a credential turns the card busy, is posted with its nonce, and the card closes', async () => {
    const pending = deferred<void>();
    auth.submitProviderToken.mockReturnValueOnce(pending.promise);
    raise();
    expect(screen.queryByTestId('auth-google-busy')).toBeNull();
    act(() => gis.props?.onCredential({ token: 'google.token', nonce: 'g'.repeat(64) }));
    // The busy mark sits with Google's button, above Apple's (#526).
    const busyMark = screen.getByTestId('auth-google-busy');
    const follows = Node.DOCUMENT_POSITION_FOLLOWING;
    expect(screen.getByTestId('gis-button').compareDocumentPosition(busyMark) & follows).toBeTruthy();
    expect(busyMark.compareDocumentPosition(screen.getByTestId('auth-apple')) & follows).toBeTruthy();
    for (const control of otherControls()) expect(isDisabled(control)).toBe(true);
    expect(isDisabled(screen.getByTestId('auth-apple'))).toBe(true);
    expect(auth.submitProviderToken).toHaveBeenCalledWith('google', {
      token: 'google.token',
      nonce: 'g'.repeat(64),
    });
    await act(async () => pending.resolve());
    expect(mode).toBeNull();
  });

  it('a refused credential shows the copy and frees the card', async () => {
    const copy = 'An Ansari account already uses this email. Sign in the way you did before, or choose Forgot password to set a password.';
    auth.submitProviderToken.mockRejectedValueOnce(new AuthError(copy, 401, 'sign-in-social'));
    raise();
    act(() => gis.props?.onCredential({ token: 't', nonce: 'g'.repeat(64) }));
    await waitFor(() => expect(note()).toBe(copy));
    expect(screen.queryByTestId('auth-google-busy')).toBeNull();
    expect(gis.props?.disabled).toBe(false);
  });

  it('a script or initialisation failure shows the unavailable copy in place of the button', () => {
    raise();
    act(() => gis.props?.onUnavailable());
    expect(screen.queryByTestId('gis-button')).toBeNull();
    const unavailable = screen.getByTestId('auth-google-unavailable');
    expect(unavailable.textContent).toBe(
      "Sign in with Google isn't available right now. Use your email below.",
    );
    // The note stands where the button stood: above Apple's (#526).
    expect(
      unavailable.compareDocumentPosition(screen.getByTestId('auth-apple')) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('Google’s script never loads: the tint in its place goes as the unavailable copy comes (#586)', async () => {
    const real = await vi.importActual<typeof import('@/lib/auth/providers/google.web')>(
      '@/lib/auth/providers/google.web',
    );
    google.googleSignIn = real.googleSignIn as unknown as Record<string, unknown>;
    configure();
    raise();
    expect(screen.getByTestId('auth-google-web').style.backgroundColor).not.toBe('');
    expect(screen.queryByTestId('auth-google-unavailable')).toBeNull();
    const script = document.head.querySelector<HTMLScriptElement>('script[src*="accounts.google.com"]');
    await act(async () => script?.onerror?.(new Event('error')));
    expect(screen.getByTestId('auth-google-unavailable')).toBeTruthy();
    expect(screen.queryByTestId('auth-google-web')).toBeNull();
  });

  it('the card opens clean again: the unavailable copy does not outlive the card', () => {
    raise();
    act(() => gis.props?.onUnavailable());
    act(() => closeAuthSheet());
    act(() => openAuthSheet('login'));
    expect(screen.getByTestId('gis-button')).toBeTruthy();
  });
});

describe('Google with its own button (the native shape, wired for phase 6)', () => {
  beforeEach(() => configure({ apple: false }));

  it('our button starts the attempt and its token is posted', async () => {
    const start = vi.fn(async () => ({ kind: 'token', token: 'native.google', nonce: 'z'.repeat(64) }));
    google.googleSignIn = { kind: 'promise', start };
    raise();
    expect(screen.queryByTestId('gis-button')).toBeNull();
    fireEvent.click(screen.getByTestId('auth-google'));
    await waitFor(() => expect(mode).toBeNull());
    expect(start).toHaveBeenCalledTimes(1);
    expect(auth.submitProviderToken).toHaveBeenCalledWith('google', {
      token: 'native.google',
      nonce: 'z'.repeat(64),
    });
  });

  it('unavailable names Google', async () => {
    google.googleSignIn = { kind: 'promise', start: async () => ({ kind: 'unavailable' }) };
    raise();
    fireEvent.click(screen.getByTestId('auth-google'));
    await waitFor(() =>
      expect(note()).toBe("Sign in with Google isn't available right now. Use your email below."),
    );
  });
});

describe('a result that arrives after the card closed', () => {
  beforeEach(() => configure());

  it('a provider token is dropped: nothing is posted, and the reopened card is clean', async () => {
    const pending = deferred<unknown>();
    apple.startAppleSignIn.mockReturnValueOnce(pending.promise);
    raise();
    fireEvent.click(screen.getByTestId('auth-apple'));
    fireEvent.click(screen.getByLabelText('Close'));
    expect(mode).toBeNull();
    act(() => openAuthSheet('login'));
    await act(async () => pending.resolve(TOKEN));
    expect(auth.submitProviderToken).not.toHaveBeenCalled();
    expect(note()).toBeNull();
    expect(isDisabled(screen.getByTestId('auth-apple'))).toBe(false);
  });

  it('an unavailable result is dropped: no copy on the reopened card', async () => {
    const pending = deferred<unknown>();
    apple.startAppleSignIn.mockReturnValueOnce(pending.promise);
    raise();
    fireEvent.click(screen.getByTestId('auth-apple'));
    act(() => closeAuthSheet());
    act(() => openAuthSheet('login'));
    await act(async () => pending.resolve({ kind: 'unavailable' }));
    expect(note()).toBeNull();
  });

  it('a session still lands (the context applies it), and the reopened card is not closed by it', async () => {
    apple.startAppleSignIn.mockResolvedValueOnce(TOKEN);
    const posting = deferred<void>();
    auth.submitProviderToken.mockReturnValueOnce(posting.promise);
    raise();
    fireEvent.click(screen.getByTestId('auth-apple'));
    await waitFor(() => expect(auth.submitProviderToken).toHaveBeenCalledTimes(1));
    act(() => closeAuthSheet());
    act(() => openAuthSheet('register'));
    await act(async () => posting.resolve());
    expect(mode).toBe('register');
  });

  it('a failed post is dropped: no copy on the reopened card', async () => {
    apple.startAppleSignIn.mockResolvedValueOnce(TOKEN);
    const posting = deferred<void>();
    auth.submitProviderToken.mockReturnValueOnce(posting.promise);
    raise();
    fireEvent.click(screen.getByTestId('auth-apple'));
    await waitFor(() => expect(auth.submitProviderToken).toHaveBeenCalledTimes(1));
    act(() => closeAuthSheet());
    act(() => openAuthSheet('login'));
    await act(async () => posting.reject(new AuthError(REFUSED_APPLE, 401, 'sign-in-social')));
    expect(note()).toBeNull();
    expect(isDisabled(screen.getByTestId('auth-submit'))).toBe(false);
  });
});

describe('Google credentials and a card that stays mounted while it leaves', () => {
  beforeEach(() => {
    configure();
    sheet.leaving = true;
  });

  const credential = { token: 'google.token', nonce: 'g'.repeat(64) };

  it('a credential that arrives while the card is leaving is dropped', () => {
    raise();
    act(() => closeAuthSheet());
    expect(screen.getByTestId('sheet').getAttribute('data-open')).toBe('false');
    // The button is still mounted, with the props the closed card gave it.
    act(() => gis.props?.onCredential(credential));
    expect(auth.submitProviderToken).not.toHaveBeenCalled();
  });

  it('closed and reopened before the exit ends: the button is remounted, and the old one is not heard', async () => {
    raise();
    const old = gis.props;
    expect(gisMounts.count).toBe(1);
    act(() => closeAuthSheet());
    act(() => openAuthSheet('login'));
    expect(gisMounts.count).toBe(2);
    act(() => old?.onCredential(credential));
    expect(auth.submitProviderToken).not.toHaveBeenCalled();
    // The new button is heard.
    act(() => gis.props?.onCredential(credential));
    expect(auth.submitProviderToken).toHaveBeenCalledWith('google', credential);
    await waitFor(() => expect(mode).toBeNull());
  });

  it('after the exit, the card opens clean and its button is heard', () => {
    raise();
    act(() => closeAuthSheet());
    act(() => sheet.exited?.());
    act(() => openAuthSheet('login'));
    act(() => gis.props?.onCredential(credential));
    expect(auth.submitProviderToken).toHaveBeenCalledTimes(1);
  });
});

describe('waiting for a provider window on the web (#532)', () => {
  beforeEach(() => configure());
  afterEach(() => vi.useRealTimers());

  const credential = { token: 'google.token', nonce: 'g'.repeat(64) };
  const UNAVAILABLE_GOOGLE = "Sign in with Google isn't available right now. Use your email below.";
  const startGoogle = () => act(() => gis.props?.onAttemptStart());
  const endGoogle = (reason: 'returned' | 'not-opened' | 'limit') =>
    act(() => gis.props?.onAttemptEnd(reason));

  function typeEmail() {
    fireEvent.change(screen.getByTestId('email-input'), { target: { value: 'a@example.com' } });
    fireEvent.change(screen.getByTestId('password-input'), { target: { value: 'hunter22' } });
  }
  const pressEmail = () => fireEvent.click(screen.getByTestId('auth-submit'));

  function expectLocked() {
    for (const control of otherControls()) expect(isDisabled(control)).toBe(true);
    expect((screen.getByTestId('email-input') as HTMLInputElement).readOnly).toBe(true);
    expect((screen.getByTestId('password-input') as HTMLInputElement).readOnly).toBe(true);
    expect(isDisabled(screen.getByTestId('auth-apple'))).toBe(true);
    expect(gis.props?.disabled).toBe(true);
    expect(isDisabled(screen.getByLabelText('Close'))).toBe(false);
  }
  function expectFree() {
    for (const control of otherControls()) expect(isDisabled(control)).toBe(false);
    expect((screen.getByTestId('email-input') as HTMLInputElement).readOnly).toBe(false);
    expect(isDisabled(screen.getByTestId('auth-apple'))).toBe(false);
    expect(gis.props?.disabled).toBe(false);
  }

  /** Presses Apple and lets the limit free the card, with Apple still silent. */
  async function releasedApple() {
    const pending = deferred<unknown>();
    apple.startAppleSignIn.mockReturnValueOnce(pending.promise);
    vi.useFakeTimers();
    fireEvent.click(screen.getByTestId('auth-apple'));
    act(() => vi.advanceTimersByTime(WAIT_LIMIT_MS));
    vi.useRealTimers();
    return pending;
  }

  describe('Google', () => {
    it('locks everything but Close from the click, and starts nothing else', () => {
      raise();
      startGoogle();
      expectLocked();
      pressEmail();
      fireEvent.click(screen.getByTestId('auth-apple'));
      expect(auth.login).not.toHaveBeenCalled();
      expect(apple.startAppleSignIn).not.toHaveBeenCalled();
      expect(auth.submitProviderToken).not.toHaveBeenCalled();
    });

    it.each([
      ['returned', null],
      ['limit', null],
      ['not-opened', UNAVAILABLE_GOOGLE],
    ] as const)('"%s" frees the card, with the note %j, and Google can be started again on the same button', (reason, copy) => {
      raise();
      startGoogle();
      endGoogle(reason);
      expectFree();
      expect(note()).toBe(copy);
      startGoogle();
      expectLocked();
      expect(note()).toBeNull();
      expect(gisMounts.count).toBe(1);
    });

    it('Close works while waiting, and the reopened card is free', () => {
      raise();
      startGoogle();
      fireEvent.click(screen.getByLabelText('Close'));
      expect(mode).toBeNull();
      act(() => openAuthSheet('login'));
      expectFree();
    });

    it('a credential is taken while waiting', async () => {
      raise();
      startGoogle();
      await act(async () => gis.props?.onCredential(credential));
      expect(auth.submitProviderToken).toHaveBeenCalledWith('google', credential);
      expect(mode).toBeNull();
    });

    it('a button that fails while waiting (a redraw) gives way to its line and frees the card', () => {
      raise();
      startGoogle();
      act(() => gis.props?.onUnavailable());
      expect(screen.getByTestId('auth-google-unavailable').textContent).toBe(UNAVAILABLE_GOOGLE);
      for (const control of otherControls()) expect(isDisabled(control)).toBe(false);
      expect(isDisabled(screen.getByTestId('auth-apple'))).toBe(false);
    });

    it('a button that fails while its credential is posted does not free the card', async () => {
      const posting = deferred<void>();
      auth.submitProviderToken.mockReturnValueOnce(posting.promise);
      raise();
      startGoogle();
      act(() => gis.props?.onCredential(credential));
      act(() => gis.props?.onUnavailable());
      for (const control of otherControls()) expect(isDisabled(control)).toBe(true);
      await act(async () => posting.resolve());
    });

    it('a credential during a second wait is taken, whichever window it is from, and only once', async () => {
      const posting = deferred<void>();
      auth.submitProviderToken.mockReturnValueOnce(posting.promise);
      raise();
      startGoogle();
      endGoogle('returned');
      startGoogle();
      act(() => gis.props?.onCredential(credential));
      act(() => gis.props?.onCredential(credential));
      expect(auth.submitProviderToken).toHaveBeenCalledTimes(1);
      expectLocked();
      await act(async () => posting.resolve());
      expect(mode).toBeNull();
    });

    it('a credential after the release is taken if nothing else has started: the card locks again, then closes', async () => {
      const posting = deferred<void>();
      auth.submitProviderToken.mockReturnValueOnce(posting.promise);
      raise();
      startGoogle();
      endGoogle('not-opened');
      act(() => gis.props?.onCredential(credential));
      expectLocked();
      expect(note()).toBeNull();
      await act(async () => posting.resolve());
      expect(mode).toBeNull();
    });

    it('a second credential while the first is posted is dropped, and the end of a wait does not free it', async () => {
      const posting = deferred<void>();
      auth.submitProviderToken.mockReturnValueOnce(posting.promise);
      raise();
      startGoogle();
      act(() => gis.props?.onCredential(credential));
      act(() => gis.props?.onCredential(credential));
      endGoogle('limit');
      expect(auth.submitProviderToken).toHaveBeenCalledTimes(1);
      expectLocked();
      await act(async () => posting.resolve());
    });

    it('a late credential is dropped, not kept, while email is in flight; one that arrives after email failed is used', async () => {
      const email = deferred<void>();
      auth.login.mockReturnValueOnce(email.promise);
      raise();
      startGoogle();
      endGoogle('returned');
      typeEmail();
      pressEmail();
      act(() => gis.props?.onCredential(credential));
      expect(auth.submitProviderToken).not.toHaveBeenCalled();
      await act(async () => email.reject(new Error('no')));
      expect(auth.submitProviderToken).not.toHaveBeenCalled();
      await act(async () => gis.props?.onCredential(credential));
      expect(auth.submitProviderToken).toHaveBeenCalledTimes(1);
    });

    it('a late credential is dropped while Apple is in flight', async () => {
      raise();
      startGoogle();
      endGoogle('returned');
      const window = deferred<unknown>();
      apple.startAppleSignIn.mockReturnValueOnce(window.promise);
      fireEvent.click(screen.getByTestId('auth-apple'));
      act(() => gis.props?.onCredential(credential));
      await act(async () => window.resolve({ kind: 'canceled' }));
      expect(auth.submitProviderToken).not.toHaveBeenCalled();
    });

    it('a click or an end from a button of a closed card changes nothing on the reopened one', () => {
      raise();
      const old = gis.props;
      act(() => closeAuthSheet());
      act(() => openAuthSheet('login'));
      act(() => old?.onAttemptStart());
      expectFree();
      startGoogle();
      act(() => old?.onAttemptEnd('returned'));
      expectLocked();
    });

    it('a failure from a button of a closed card neither frees the reopened one nor takes its button', () => {
      raise();
      const old = gis.props;
      act(() => closeAuthSheet());
      act(() => openAuthSheet('login'));
      startGoogle();
      act(() => old?.onUnavailable());
      expectLocked();
      expect(screen.queryByTestId('auth-google-unavailable')).toBeNull();
      expect(screen.getByTestId('gis-button')).toBeTruthy();
    });
  });

  describe('Apple', () => {
    it('is freed at the limit, not before, with no note', () => {
      apple.startAppleSignIn.mockReturnValueOnce(new Promise(() => {}));
      raise();
      vi.useFakeTimers();
      fireEvent.click(screen.getByTestId('auth-apple'));
      act(() => vi.advanceTimersByTime(WAIT_LIMIT_MS - 1));
      expectLocked();
      act(() => vi.advanceTimersByTime(1));
      expectFree();
      expect(note()).toBeNull();
    });

    it('a start that throws, which none should, frees the card with the note and stops the limit', async () => {
      apple.startAppleSignIn.mockRejectedValueOnce(new Error('library text'));
      raise();
      vi.useFakeTimers();
      fireEvent.click(screen.getByTestId('auth-apple'));
      expectLocked();
      expect(vi.getTimerCount()).toBe(1);
      await act(async () => {});
      expectFree();
      expect(note()).toBe("Sign in with Apple isn't available right now. Use your email below.");
      expect(vi.getTimerCount()).toBe(0);
      expect(auth.submitProviderToken).not.toHaveBeenCalled();
    });

    it('a start that throws after the release does not unlock or mark a newer attempt', async () => {
      raise();
      const pending = await releasedApple();
      startGoogle();
      await act(async () => pending.reject(new Error('library text')));
      expectLocked();
      expect(note()).toBeNull();
    });

    it('a token after the release is used if nothing else has started', async () => {
      raise();
      const pending = await releasedApple();
      await act(async () => pending.resolve(TOKEN));
      expect(auth.submitProviderToken).toHaveBeenCalledTimes(1);
      expect(mode).toBeNull();
    });

    it('a late token is dropped while email or Google is in flight, and used once email has failed', async () => {
      raise();
      const first = await releasedApple();
      startGoogle();
      await act(async () => first.resolve(TOKEN));
      expect(auth.submitProviderToken).not.toHaveBeenCalled();
      expectLocked();
      endGoogle('returned');

      const second = await releasedApple();
      const email = deferred<void>();
      auth.login.mockReturnValueOnce(email.promise);
      typeEmail();
      pressEmail();
      await act(async () => email.reject(new Error('no')));
      await act(async () => second.resolve(TOKEN));
      expect(auth.submitProviderToken).toHaveBeenCalledTimes(1);
    });

    it.each([['canceled'], ['unavailable']] as const)('a late "%s" neither unlocks nor marks a newer attempt', async (kind) => {
      raise();
      const pending = await releasedApple();
      startGoogle();
      await act(async () => pending.resolve({ kind }));
      expectLocked();
      expect(note()).toBeNull();
    });

    it.each([
      ['a token', TOKEN],
      ['a cancel', { kind: 'canceled' }],
      ['a failure', { kind: 'unavailable' }],
    ])('a second Apple attempt rules out the first one: %s, during it or after it', async (_label, result) => {
      raise();
      const first = await releasedApple();
      const other = await releasedApple();
      const third = deferred<unknown>();
      apple.startAppleSignIn.mockReturnValueOnce(third.promise);
      fireEvent.click(screen.getByTestId('auth-apple'));
      await act(async () => first.resolve(result));
      expectLocked();
      expect(note()).toBeNull();
      await act(async () => third.resolve({ kind: 'canceled' }));
      await act(async () => other.resolve(result));
      expect(auth.submitProviderToken).not.toHaveBeenCalled();
      expect(note()).toBeNull();
      expectFree();
    });

    it('the limit is for the window only: posting stays locked past it, until the answer', async () => {
      const posting = deferred<void>();
      auth.submitProviderToken.mockReturnValueOnce(posting.promise);
      apple.startAppleSignIn.mockResolvedValueOnce(TOKEN);
      raise();
      vi.useFakeTimers();
      fireEvent.click(screen.getByTestId('auth-apple'));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(WAIT_LIMIT_MS * 3);
      });
      expect(auth.submitProviderToken).toHaveBeenCalledTimes(1);
      expectLocked();
      await act(async () => posting.resolve());
      expect(mode).toBeNull();
    });
  });

  describe('a late failure from a card that was closed', () => {
    it('email: it neither unlocks nor marks the reopened card', async () => {
      const pending = deferred<void>();
      auth.login.mockReturnValueOnce(pending.promise);
      raise();
      typeEmail();
      pressEmail();
      fireEvent.click(screen.getByLabelText('Close'));
      act(() => openAuthSheet('login'));
      startGoogle();
      await act(async () => pending.reject(new Error('late')));
      expectLocked();
      expect(screen.queryByTestId('auth-error')).toBeNull();
    });
  });
});
