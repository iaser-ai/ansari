// @vitest-environment jsdom
// `app/delete-account.tsx` with Apple (#466, S10, spec section 5): each rule
// as the page shows it. Apple's sheet, the account endpoints and the auth
// context are stood in for at their boundaries; the rules themselves are
// lib/auth/delete-with-apple.ts, run for real here.
import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

const routerDouble = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }));
vi.mock('expo-router', () => ({ router: routerDouble }));
vi.mock('@/components/PressableScale', async () => {
  const { Pressable } = await import('react-native');
  return { PressableScale: Pressable };
});
vi.mock('@/components/AuthPage', () => ({
  AuthPage: ({
    title,
    subtitle,
    children,
  }: {
    title: string;
    subtitle: string;
    children: React.ReactNode;
  }) => (
    <div data-testid="auth-page">
      <h1>{title}</h1>
      <p>{subtitle}</p>
      {children}
    </div>
  ),
  authPageStyles: {},
}));
const openAuthSheet = vi.hoisted(() => vi.fn());
vi.mock('@/lib/authSheet', () => ({ openAuthSheet }));

const auth = vi.hoisted(() => ({
  deleteAccount: vi.fn(async () => {}),
  freshAccountToken: vi.fn(async () => 'fresh-jwt'),
  checkSession: vi.fn(async () => {}),
}));
vi.mock('@/lib/auth/context', () => ({
  useAuth: () => ({
    status: 'signedIn',
    isGuest: false,
    session: { firstName: 'Amina', lastName: 'Yusuf', sessionToken: 's' },
    ...auth,
  }),
}));
const appleCode = vi.hoisted(() => ({
  APPLE_REVOKE_CLIENT: 'ios' as 'ios' | 'web' | null,
  offered: true,
  requestAppleCode: vi.fn(async (): Promise<{ kind: string; code?: string }> => ({ kind: 'code', code: 'fresh-code' })),
  prepareAppleCode: vi.fn((): void => {}),
}));
vi.mock('@/lib/auth/apple-code', () => ({
  get APPLE_REVOKE_CLIENT() {
    return appleCode.APPLE_REVOKE_CLIENT;
  },
  appleCodeOffered: () => appleCode.offered,
  requestAppleCode: appleCode.requestAppleCode,
  prepareAppleCode: appleCode.prepareAppleCode,
}));
const authApi = vi.hoisted(() => ({
  appleLinked: vi.fn(async (): Promise<string> => 'linked'),
  revokeApple: vi.fn(async (): Promise<Record<string, unknown>> => ({ kind: 'revoked' })),
}));
vi.mock('@/lib/auth/client', () => ({ authApi }));

import { AccountSessionEndedError } from '@/lib/auth/errors';
import DeleteAccountScreen, { APPLE_CHOICE_COPY, APPLE_READ_TIMEOUT_MS } from '@/app/delete-account';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  appleCode.APPLE_REVOKE_CLIENT = 'ios';
  appleCode.offered = true;
  authApi.appleLinked.mockImplementation(async () => 'linked');
  authApi.revokeApple.mockImplementation(async () => ({ kind: 'revoked' }));
  appleCode.requestAppleCode.mockImplementation(async () => ({ kind: 'code', code: 'fresh-code' }));
  auth.deleteAccount.mockImplementation(async () => {});
  auth.freshAccountToken.mockImplementation(async () => 'fresh-jwt');
});

const press = async (testID: string) => {
  await act(async () => {
    fireEvent.click(screen.getByTestId(testID));
  });
};

async function confirm() {
  render(<DeleteAccountScreen />);
  await act(async () => {});
  await press('delete-start');
  await press('delete-confirm');
}

const deletedPage = () => screen.queryByText('Your account has been deleted');
const choiceText = () => screen.queryByTestId('delete-apple-choice')?.textContent ?? null;

describe('the account has an Apple identity, on a platform with an Apple sheet', () => {
  it('apple_linked is read once when the page opens, with a fresh JWT', async () => {
    render(<DeleteAccountScreen />);
    await act(async () => {});
    expect(auth.freshAccountToken).toHaveBeenCalledTimes(1);
    expect(authApi.appleLinked).toHaveBeenCalledWith('fresh-jwt');
  });

  it('Apple JS is prepared once the account is known to be linked, before any tap', async () => {
    render(<DeleteAccountScreen />);
    await act(async () => {});
    expect(appleCode.prepareAppleCode).toHaveBeenCalledTimes(1);
    expect(appleCode.requestAppleCode).not.toHaveBeenCalled();
  });

  it('the confirm button waits for the apple_linked read, so a tap never waits on the network before Apple', async () => {
    let finish!: (value: string) => void;
    authApi.appleLinked.mockImplementationOnce(() => new Promise<string>((resolve) => (finish = resolve)));
    render(<DeleteAccountScreen />);
    await act(async () => {});
    await press('delete-start');
    const confirmButton = screen.getByTestId('delete-confirm');
    expect(confirmButton.getAttribute('aria-disabled')).toBe('true');
    await press('delete-confirm');
    expect(appleCode.requestAppleCode).not.toHaveBeenCalled();
    await act(async () => finish('linked'));
    expect(screen.getByTestId('delete-confirm').getAttribute('aria-disabled')).not.toBe('true');
    await press('delete-confirm');
    expect(appleCode.requestAppleCode).toHaveBeenCalledTimes(1);
  });

  it('on the web: the revoke names client web', async () => {
    appleCode.APPLE_REVOKE_CLIENT = 'web';
    await confirm();
    expect(authApi.revokeApple).toHaveBeenCalledWith('fresh-jwt', 'fresh-code', 'web');
    expect(deletedPage()).toBeTruthy();
  });

  it("204: Apple's code, the revoke, then the delete; the deleted page", async () => {
    await confirm();
    expect(appleCode.requestAppleCode).toHaveBeenCalledTimes(1);
    expect(authApi.revokeApple).toHaveBeenCalledWith('fresh-jwt', 'fresh-code', 'ios');
    expect(auth.deleteAccount).toHaveBeenCalledTimes(1);
    expect(deletedPage()).toBeTruthy();
  });

  it("a cancel of Apple's sheet: nothing is revoked or deleted, and the page stays", async () => {
    appleCode.requestAppleCode.mockImplementationOnce(async () => ({ kind: 'canceled' }));
    await confirm();
    expect(authApi.revokeApple).not.toHaveBeenCalled();
    expect(auth.deleteAccount).not.toHaveBeenCalled();
    expect(deletedPage()).toBeNull();
    expect(screen.getByTestId('delete-confirm')).toBeTruthy();
  });

  it('409: nothing deleted; try again (a new code), or delete without disconnecting', async () => {
    authApi.revokeApple.mockImplementationOnce(async () => ({ kind: 'answered', status: 409, code: 'APPLE_ID_MISMATCH' }));
    await confirm();
    expect(auth.deleteAccount).not.toHaveBeenCalled();
    expect(choiceText()).toBe(APPLE_CHOICE_COPY.mismatch.retry);
    await press('delete-apple-retry');
    expect(appleCode.requestAppleCode).toHaveBeenCalledTimes(2);
    expect(deletedPage()).toBeTruthy();
  });

  it('409, then "delete without disconnecting": deleted, and Apple is not asked again', async () => {
    authApi.revokeApple.mockImplementationOnce(async () => ({ kind: 'answered', status: 409, code: 'APPLE_ID_MISMATCH' }));
    await confirm();
    await press('delete-apple-skip');
    expect(appleCode.requestAppleCode).toHaveBeenCalledTimes(1);
    expect(authApi.revokeApple).toHaveBeenCalledTimes(1);
    expect(auth.deleteAccount).toHaveBeenCalledTimes(1);
    expect(deletedPage()).toBeTruthy();
  });

  it("Apple's sheet fails (unavailable): the same two choices", async () => {
    appleCode.requestAppleCode.mockImplementationOnce(async () => ({ kind: 'unavailable' }));
    await confirm();
    expect(choiceText()).toBe(APPLE_CHOICE_COPY.unavailable.retry);
    expect(screen.getByTestId('delete-apple-retry')).toBeTruthy();
    expect(screen.getByTestId('delete-apple-skip')).toBeTruthy();
  });

  it.each([
    ['30 s', 30, true],
    ['an hour', 3600, false],
  ])('429 with X-Retry-After of %s: "try again" offered: %s', async (_label, retryAfterSeconds, retry) => {
    authApi.revokeApple.mockImplementationOnce(async () => ({ kind: 'answered', status: 429, retryAfterSeconds }));
    await confirm();
    expect(auth.deleteAccount).not.toHaveBeenCalled();
    expect(choiceText()).toBe(retry ? APPLE_CHOICE_COPY['rate-limited'].retry : APPLE_CHOICE_COPY['rate-limited'].noRetry);
    expect(screen.queryByTestId('delete-apple-retry') !== null).toBe(retry);
    expect(screen.getByTestId('delete-apple-skip')).toBeTruthy();
  });

  it.each([
    ['400', { kind: 'answered', status: 400 }],
    ['404', { kind: 'answered', status: 404 }],
    ['502', { kind: 'answered', status: 502 }],
    ['503', { kind: 'answered', status: 503 }],
    ['an unlisted 4xx (403)', { kind: 'answered', status: 403 }],
    ['no answer', { kind: 'no-answer' }],
  ])('%s: deleted anyway', async (_label, answer) => {
    authApi.revokeApple.mockImplementationOnce(async () => answer);
    await confirm();
    expect(auth.deleteAccount).toHaveBeenCalledTimes(1);
    expect(deletedPage()).toBeTruthy();
  });

  it('401: the session-ended page; nothing deleted', async () => {
    authApi.revokeApple.mockImplementationOnce(async () => ({ kind: 'answered', status: 401 }));
    await confirm();
    expect(auth.checkSession).toHaveBeenCalledTimes(1);
    expect(auth.deleteAccount).not.toHaveBeenCalled();
    expect(screen.getByText('Your session has ended')).toBeTruthy();
  });

  it('revoked, then the delete fails: the account stays, the page says so, and a retry deletes without a new code', async () => {
    auth.deleteAccount.mockImplementationOnce(async () => Promise.reject(new Error('lost response')));
    await confirm();
    expect(screen.getByTestId('delete-error')).toBeTruthy();
    expect(deletedPage()).toBeNull();
    await press('delete-confirm');
    expect(appleCode.requestAppleCode).toHaveBeenCalledTimes(1);
    expect(authApi.revokeApple).toHaveBeenCalledTimes(1);
    expect(auth.deleteAccount).toHaveBeenCalledTimes(2);
    expect(deletedPage()).toBeTruthy();
  });

  it('a session that ended during the delete: the existing ended page', async () => {
    auth.deleteAccount.mockImplementationOnce(async () => Promise.reject(new AccountSessionEndedError()));
    await confirm();
    expect(screen.getByText('Your session has ended')).toBeTruthy();
  });
});

describe('deletion exactly as today: Apple is never asked', () => {
  it('apple_linked false', async () => {
    authApi.appleLinked.mockImplementation(async () => 'not-linked');
    await confirm();
    expect(appleCode.prepareAppleCode).not.toHaveBeenCalled();
    expect(appleCode.requestAppleCode).not.toHaveBeenCalled();
    expect(auth.deleteAccount).toHaveBeenCalledTimes(1);
    expect(deletedPage()).toBeTruthy();
  });

  it('apple_linked cannot be read (no fresh JWT)', async () => {
    auth.freshAccountToken.mockImplementationOnce(async () => Promise.reject(new Error('offline')));
    await confirm();
    expect(appleCode.requestAppleCode).not.toHaveBeenCalled();
    expect(auth.deleteAccount).toHaveBeenCalledTimes(1);
  });

  it('a platform with no Apple sheet (Android, plain http): apple_linked is not even read', async () => {
    appleCode.APPLE_REVOKE_CLIENT = null;
    appleCode.offered = false;
    await confirm();
    expect(auth.freshAccountToken).not.toHaveBeenCalled();
    expect(authApi.appleLinked).not.toHaveBeenCalled();
    expect(appleCode.requestAppleCode).not.toHaveBeenCalled();
    expect(auth.deleteAccount).toHaveBeenCalledTimes(1);
  });
});

describe('the apple_linked read never holds a deletion hostage', () => {
  const isDisabled = () => screen.getByTestId('delete-confirm').getAttribute('aria-disabled') === 'true';

  it.each([
    ['the JWT never comes', () => auth.freshAccountToken.mockImplementationOnce(() => new Promise<string>(() => {}))],
    ['apple_linked never answers', () => authApi.appleLinked.mockImplementationOnce(() => new Promise<string>(() => {}))],
  ])('%s: the button frees at APPLE_READ_TIMEOUT_MS and the account is deleted with no Apple step', async (_label, hang) => {
    vi.useFakeTimers();
    try {
      hang();
      render(<DeleteAccountScreen />);
      await act(async () => {});
      await press('delete-start');
      expect(isDisabled()).toBe(true);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(APPLE_READ_TIMEOUT_MS - 1);
      });
      expect(isDisabled()).toBe(true);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(isDisabled()).toBe(false);
      await press('delete-confirm');
      expect(appleCode.requestAppleCode).not.toHaveBeenCalled();
      expect(authApi.revokeApple).not.toHaveBeenCalled();
      expect(auth.deleteAccount).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('prepareAppleCode throwing: the button is usable, and the deletion still offers the Apple step', async () => {
    appleCode.prepareAppleCode.mockImplementationOnce(() => {
      throw new Error('script insertion failed');
    });
    render(<DeleteAccountScreen />);
    await act(async () => {});
    await press('delete-start');
    expect(isDisabled()).toBe(false);
    await press('delete-confirm');
    expect(appleCode.requestAppleCode).toHaveBeenCalledTimes(1);
    expect(authApi.revokeApple).toHaveBeenCalledTimes(1);
    expect(auth.deleteAccount).toHaveBeenCalledTimes(1);
  });
});
