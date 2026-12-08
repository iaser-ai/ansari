import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Google on iOS and Android (#466, spec section 3), against a stand-in for
 * `react-native-nitro-google-signin` at its module boundary (its real helper
 * semantics are pinned by google-library.contract.test.ts) and
 * `expo-crypto`'s generator.
 */

const platform = vi.hoisted(() => ({ os: 'ios' }));
vi.mock('react-native', () => ({
  Platform: {
    get OS() {
      return platform.os;
    },
  },
}));

type Response = { type: string; data?: { idToken?: unknown } | null };
const client = vi.hoisted(() => ({
  configure: vi.fn(),
  checkPlayServices: vi.fn(async () => {}),
  signIn: vi.fn(),
  createAccount: vi.fn(),
  presentExplicitSignIn: vi.fn(),
  signOut: vi.fn(async () => {}),
}));
const google = vi.hoisted(() => ({
  GoogleOneTapSignIn: client,
  statusCodes: { SIGN_IN_CANCELLED: 'SIGN_IN_CANCELLED', PLAY_SERVICES_NOT_AVAILABLE: 'PLAY_SERVICES_NOT_AVAILABLE' },
  isCancelledResponse: (r: Response) => r.type === 'cancelled',
  isSuccessResponse: (r: Response) => r.type === 'success' && r.data != null,
}));
// Real random bytes from Node's Web Crypto: two nonces drawn in the same
// millisecond must differ, as they do from expo-crypto's native generator.
// (A stand-in seeded from Date.now() gave equal nonces within one ms.)
const expoCrypto = vi.hoisted(() => ({
  getRandomValues: (bytes: Uint8Array) => {
    bytes.set(globalThis.crypto.getRandomValues(new Uint8Array(bytes.length)));
    return bytes;
  },
}));

const IDS: import('./config').ProviderIds = {
  googleWebClientId: 'web.apps.googleusercontent.com',
  googleIosClientId: 'ios.apps.googleusercontent.com',
  appleServicesId: null,
  appleSignIn: true,
};

/** An ID-token-shaped string whose payload carries `nonce`. */
function idToken(nonce: string | undefined, label = 'x'): string {
  const payload = Buffer.from(JSON.stringify({ nonce, label })).toString('base64url');
  return `header.${payload}.sig-${label}`;
}

/** The nonce this attempt configured the library with. */
const configuredNonce = () => (client.configure.mock.calls.at(-1)?.[0] as { nonce: string }).nonce;

/** Answers with a token for the nonce configured at the time of the call. */
const freshToken = (label = 'fresh') => async () => ({ type: 'success', data: { idToken: idToken(configuredNonce(), label) } });
const none = async () => ({ type: 'noSavedCredentialFound', data: null });

let mod: typeof import('./google.native');

async function load(options: { google?: 'missing'; crypto?: 'missing' } = {}) {
  vi.resetModules();
  vi.doMock('react-native-nitro-google-signin', () => {
    if (options.google === 'missing') throw new Error('NitroModules are not available');
    return google;
  });
  vi.doMock('expo-crypto', () => {
    if (options.crypto === 'missing') throw new Error('Cannot find native module ExpoCrypto');
    return expoCrypto;
  });
  mod = await import('./google.native');
}

async function start(ids = IDS) {
  if (mod.googleSignIn.kind !== 'promise') throw new Error('expected the promise shape');
  return mod.googleSignIn.start(ids);
}

beforeEach(async () => {
  platform.os = 'ios';
  client.signIn.mockImplementation(none);
  client.createAccount.mockImplementation(none);
  client.presentExplicitSignIn.mockImplementation(none);
  await load();
});

afterEach(() => {
  vi.clearAllMocks();
  client.checkPlayServices.mockImplementation(async () => {});
});

describe('configuration, before every attempt', () => {
  it('iOS: the web id, the iOS id and a fresh nonce each time', async () => {
    client.signIn.mockImplementation(freshToken());
    await start();
    await start();
    expect(client.configure).toHaveBeenCalledTimes(2);
    const [first, second] = client.configure.mock.calls.map((call) => call[0]);
    expect(first).toEqual({
      webClientId: IDS.googleWebClientId,
      iosClientId: IDS.googleIosClientId,
      nonce: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(second.nonce).not.toBe(first.nonce);
  });

  it('Android: the web id and a fresh nonce, no iOS id; Play Services are checked first', async () => {
    platform.os = 'android';
    client.signIn.mockImplementation(freshToken());
    await start();
    expect(client.configure.mock.calls[0]?.[0]).toEqual({
      webClientId: IDS.googleWebClientId,
      nonce: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(client.checkPlayServices).toHaveBeenCalledTimes(1);
    // No Google resolution dialog: the app's own line is shown instead.
    expect(client.checkPlayServices).toHaveBeenCalledWith(false);
    expect(client.checkPlayServices.mock.invocationCallOrder[0]).toBeLessThan(
      client.signIn.mock.invocationCallOrder[0] as number,
    );
  });

  it('iOS checks no Play Services', async () => {
    client.signIn.mockImplementation(freshToken());
    await start();
    expect(client.checkPlayServices).not.toHaveBeenCalled();
  });

  it('Play Services missing on Android: unavailable, and no sheet is started', async () => {
    platform.os = 'android';
    client.checkPlayServices.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'PLAY_SERVICES_NOT_AVAILABLE' }));
    expect(await start()).toEqual({ kind: 'unavailable' });
    expect(client.signIn).not.toHaveBeenCalled();
  });
});

describe('the trimmed-id rule: the iOS sheet never starts without an iOS client id', () => {
  it('no iOS id on iOS: unavailable, and the library is never configured', async () => {
    expect(await start({ ...IDS, googleIosClientId: null })).toEqual({ kind: 'unavailable' });
    expect(client.configure).not.toHaveBeenCalled();
    expect(client.signIn).not.toHaveBeenCalled();
  });

  it('a padded or blank id never reaches the sheet: the ids come trimmed from providerIds', async () => {
    const { providerIds } = await import('./config');
    const ids = providerIds({ googleWebClientId: ' web ', googleIosClientId: '   ', appleSignIn: 'true' });
    expect(await start(ids)).toEqual({ kind: 'unavailable' });
    expect(client.configure).not.toHaveBeenCalled();
    const padded = providerIds({ googleWebClientId: ' web ', googleIosClientId: '\tios.apps.googleusercontent.com\n', appleSignIn: 'true' });
    client.signIn.mockImplementation(freshToken());
    await start(padded);
    expect(client.configure.mock.calls[0]?.[0]).toMatchObject({ webClientId: 'web', iosClientId: 'ios.apps.googleusercontent.com' });
  });

  it('no web id on either platform: unavailable', async () => {
    for (const os of ['ios', 'android']) {
      platform.os = os;
      expect(await start({ ...IDS, googleWebClientId: null })).toEqual({ kind: 'unavailable' });
    }
    expect(client.configure).not.toHaveBeenCalled();
  });
});

describe('the cascade', () => {
  it('signIn() with this attempt’s token: the token, and nothing more is asked', async () => {
    client.signIn.mockImplementation(freshToken('silent'));
    const result = await start();
    expect(result).toEqual({ kind: 'token', token: idToken(configuredNonce(), 'silent'), nonce: configuredNonce() });
    expect(client.createAccount).not.toHaveBeenCalled();
  });

  it('no saved credential moves on: createAccount(), then presentExplicitSignIn()', async () => {
    client.presentExplicitSignIn.mockImplementation(freshToken('explicit'));
    const result = await start();
    expect(result.kind === 'token' && result.token).toBe(idToken(configuredNonce(), 'explicit'));
    expect(client.signIn).toHaveBeenCalledTimes(1);
    expect(client.createAccount).toHaveBeenCalledTimes(1);
  });

  it('iOS: a restored session with an older token moves the cascade on and is never sent', async () => {
    const stale = idToken('0'.repeat(64), 'restored');
    client.signIn.mockResolvedValue({ type: 'success', data: { idToken: stale } });
    client.createAccount.mockImplementation(freshToken('chooser'));
    const result = await start();
    expect(result.kind).toBe('token');
    expect(result.kind === 'token' && result.token).not.toBe(stale);
    expect(result.kind === 'token' && result.token).toBe(idToken(configuredNonce(), 'chooser'));
  });

  it('a stale token at every step: unavailable, never the stale token', async () => {
    const stale = { type: 'success', data: { idToken: idToken('0'.repeat(64)) } };
    client.signIn.mockResolvedValue(stale);
    client.createAccount.mockResolvedValue(stale);
    client.presentExplicitSignIn.mockResolvedValue(stale);
    expect(await start()).toEqual({ kind: 'unavailable' });
  });

  it('a token with no nonce claim, or not a JWT, is not used', async () => {
    client.signIn.mockResolvedValue({ type: 'success', data: { idToken: idToken(undefined) } });
    client.createAccount.mockResolvedValue({ type: 'success', data: { idToken: 'opaque' } });
    expect(await start()).toEqual({ kind: 'unavailable' });
  });

  it('nothing at any step: unavailable', async () => {
    expect(await start()).toEqual({ kind: 'unavailable' });
  });
});

describe('a cancel is the library’s own signal only', () => {
  it('the cancelled response, at any step', async () => {
    client.createAccount.mockResolvedValueOnce({ type: 'cancelled', data: null });
    expect(await start()).toEqual({ kind: 'canceled' });
    expect(client.presentExplicitSignIn).not.toHaveBeenCalled();
  });

  it('the SIGN_IN_CANCELLED code', async () => {
    client.signIn.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'SIGN_IN_CANCELLED' }));
    expect(await start()).toEqual({ kind: 'canceled' });
  });

  it.each([
    ['an error whose text says cancel', Object.assign(new Error('The user cancelled'), { code: 'ONE_TAP_START_FAILED' })],
    ['a cancel message with no code', new Error('SIGN_IN_CANCELLED')],
    ['a developer error', Object.assign(new Error('x'), { code: 'DEVELOPER_ERROR' })],
  ])('%s is unavailable', async (_label, error) => {
    client.signIn.mockRejectedValueOnce(error);
    expect(await start()).toEqual({ kind: 'unavailable' });
  });
});

describe('a library whose shape changed', () => {
  it('no statusCodes: a thrown error is unavailable, never canceled, and nothing throws', async () => {
    const statusCodes = google.statusCodes;
    (google as { statusCodes?: unknown }).statusCodes = undefined;
    try {
      client.signIn.mockRejectedValueOnce(new Error('no code at all'));
      expect(await start()).toEqual({ kind: 'unavailable' });
      client.signIn.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'SIGN_IN_CANCELLED' }));
      expect(await start()).toEqual({ kind: 'unavailable' });
    } finally {
      google.statusCodes = statusCodes;
    }
  });
});

describe('sign-out, then sign-in again', () => {
  it('the next attempt waits for the clearing to finish before it configures the library', async () => {
    let finish!: () => void;
    client.signOut.mockImplementationOnce(() => new Promise<void>((resolve) => (finish = resolve)));
    client.signIn.mockImplementation(freshToken());
    const cleared = mod.clearGoogleAccount();
    const attempt = start();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(client.signOut).toHaveBeenCalledTimes(1);
    expect(client.configure).not.toHaveBeenCalled();
    finish();
    await cleared;
    expect((await attempt).kind).toBe('token');
    expect(client.signOut.mock.invocationCallOrder[0]).toBeLessThan(
      client.configure.mock.invocationCallOrder[0] as number,
    );
  });

  it('a clearing still running after CLEAR_WAIT_MS: unavailable, and Google is never touched', async () => {
    vi.useFakeTimers();
    try {
      client.signOut.mockImplementationOnce(() => new Promise<void>(() => {}));
      client.signIn.mockImplementation(freshToken());
      void mod.clearGoogleAccount();
      const attempt = start();
      await vi.advanceTimersByTimeAsync(mod.CLEAR_WAIT_MS);
      expect(await attempt).toEqual({ kind: 'unavailable' });
      expect(client.configure).not.toHaveBeenCalled();
      expect(client.signIn).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('two clearings at once: the attempt waits for both, not only the last', async () => {
    let finishFirst!: () => void;
    let finishSecond!: () => void;
    client.signOut
      .mockImplementationOnce(() => new Promise<void>((resolve) => (finishFirst = resolve)))
      .mockImplementationOnce(() => new Promise<void>((resolve) => (finishSecond = resolve)));
    client.signIn.mockImplementation(freshToken());
    void mod.clearGoogleAccount();
    void mod.clearGoogleAccount();
    const attempt = start();
    await new Promise((resolve) => setTimeout(resolve, 20));
    finishSecond();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(client.configure).not.toHaveBeenCalled();
    finishFirst();
    expect((await attempt).kind).toBe('token');
  });

  it('with nothing being cleared, an attempt starts at once', async () => {
    client.signIn.mockImplementation(freshToken());
    await mod.clearGoogleAccount();
    expect((await start()).kind).toBe('token');
  });
});

describe('loading', () => {
  it('the library cannot be loaded (an older binary): unavailable, nothing thrown', async () => {
    await load({ google: 'missing' });
    expect(await start()).toEqual({ kind: 'unavailable' });
  });

  it('no nonce generator: unavailable, and the library is never configured', async () => {
    await load({ crypto: 'missing' });
    expect(await start()).toEqual({ kind: 'unavailable' });
    expect(client.configure).not.toHaveBeenCalled();
  });

  it('configure throwing: unavailable', async () => {
    client.configure.mockImplementationOnce(() => {
      throw new Error('bad config');
    });
    expect(await start()).toEqual({ kind: 'unavailable' });
  });
});

describe('clearGoogleAccount (sign-out)', () => {
  it("signs the library's account out", async () => {
    await mod.clearGoogleAccount();
    expect(client.signOut).toHaveBeenCalledTimes(1);
  });

  it('never throws: not when signOut fails, not when the library cannot be loaded', async () => {
    client.signOut.mockRejectedValueOnce(new Error('SIGN_OUT_FAILED'));
    await expect(mod.clearGoogleAccount()).resolves.toBeUndefined();
    await load({ google: 'missing' });
    await expect(mod.clearGoogleAccount()).resolves.toBeUndefined();
  });
});
