import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
const secure = vi.hoisted(() => ({
  getItemAsync: vi.fn(async (): Promise<string | null> => null),
  setItemAsync: vi.fn(async () => {}),
  deleteItemAsync: vi.fn(async () => {}),
}));
vi.mock('expo-secure-store', () => secure);

import { authErrorText } from '@/lib/auth/error-text';
import { StorageUnavailableError } from '@/lib/auth/errors';
import { clearSession, loadGuestCredentials, loadSession, saveGuestCredentials, saveSession } from '@/lib/auth/store';

/** A phone's Keychain or Keystore failing: a person never reads its own text (#484). */
describe("a phone's storage failure is the one storage error", () => {
  const failure = new Error('Calling the setValueWithKeyAsync function has failed: errSecInteractionNotAllowed');
  const session = { accessToken: 'a', sessionToken: 's', firstName: '', lastName: '', isGuest: true };

  beforeEach(() => {
    for (const call of Object.values(secure)) call.mockRejectedValue(failure);
  });

  it.each<[string, () => Promise<unknown>]>([
    ['saving a session', () => saveSession(session)],
    ['saving the guest', () => saveGuestCredentials({ email: 'e', password: 'p' })],
    ['clearing the session', clearSession],
    ['reading the session', loadSession],
    ['reading the guest', loadGuestCredentials],
  ])('%s', async (_label, work) => {
    const error = await work().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(StorageUnavailableError);
    expect(authErrorText(error, '')).toBe('Local storage is unavailable; the session cannot be saved.');
  });
});
