import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The installed `react-native-nitro-google-signin` (#466, spec Success
 * Criteria): its own JavaScript, loaded with only the native boundary
 * (`react-native-nitro-modules`) stood in for, pinning every literal and
 * method `google.native.ts` relies on. A library upgrade that renames,
 * reshapes or re-codes any of them fails here by name.
 */

const hybrid = vi.hoisted(() => ({
  configure: vi.fn(),
  checkPlayServices: vi.fn(async () => {}),
  signIn: vi.fn(),
  createAccount: vi.fn(),
  presentExplicitSignIn: vi.fn(),
  signOut: vi.fn(async () => {}),
}));
const created = vi.hoisted(() => [] as string[]);
vi.mock('react-native-nitro-modules', () => ({
  NitroModules: {
    createHybridObject: (name: string) => {
      created.push(name);
      return hybrid;
    },
  },
  getHostComponent: () => () => null,
  callback: (fn: unknown) => fn,
}));

import * as library from 'react-native-nitro-google-signin';

const VERSION = (
  JSON.parse(
    readFileSync(createRequire(import.meta.url).resolve('react-native-nitro-google-signin/package.json'), 'utf8'),
  ) as { version: string }
).version;

beforeEach(() => vi.clearAllMocks());

describe(`react-native-nitro-google-signin ${VERSION}, its JavaScript`, () => {
  it('is the version this adapter was written against', () => {
    expect(VERSION).toBe('2.3.1');
  });

  it('creates one hybrid object, NitroGoogleSignin', () => {
    expect(created).toEqual(['NitroGoogleSignin']);
  });

  it('exposes the methods the adapter calls', () => {
    for (const method of ['configure', 'checkPlayServices', 'signIn', 'createAccount', 'presentExplicitSignIn', 'signOut']) {
      expect(typeof (library.GoogleOneTapSignIn as Record<string, unknown>)[method], method).toBe('function');
    }
  });

  it('configure hands the nonce, the web id and the iOS id to the native side unchanged (no hashing in JS)', () => {
    const params = { webClientId: 'web.apps.googleusercontent.com', iosClientId: 'ios.apps.googleusercontent.com', nonce: 'a'.repeat(64) };
    library.GoogleOneTapSignIn.configure(params);
    expect(hybrid.configure).toHaveBeenCalledWith(params);
  });

  it('each cascade step and signOut call the native method of the same name', async () => {
    const answer = { type: 'noSavedCredentialFound', data: null };
    for (const step of ['signIn', 'createAccount', 'presentExplicitSignIn'] as const) {
      hybrid[step].mockResolvedValueOnce(answer);
      expect(await library.GoogleOneTapSignIn[step]()).toEqual(answer);
      expect(hybrid[step]).toHaveBeenCalledTimes(1);
    }
    await library.GoogleOneTapSignIn.signOut();
    expect(hybrid.signOut).toHaveBeenCalledTimes(1);
    await library.GoogleOneTapSignIn.checkPlayServices();
    expect(hybrid.checkPlayServices).toHaveBeenCalledTimes(1);
  });

  it("checkPlayServices' one argument is the resolution-dialog flag, passed to the native side as given", async () => {
    await library.GoogleOneTapSignIn.checkPlayServices(false);
    expect(hybrid.checkPlayServices).toHaveBeenCalledWith(false);
    // The declaration names it, so a reorder or a rename fails here.
    const packageDir = dirname(createRequire(import.meta.url).resolve('react-native-nitro-google-signin/package.json'));
    const declarations = readFileSync(join(packageDir, 'lib/typescript/src/GoogleOneTapSignIn.d.ts'), 'utf8');
    expect(declarations).toContain('checkPlayServices(showErrorResolutionDialog?: boolean): Promise<void>;');
  });

  it('the native side gives Google the configured nonce as it is, on iOS and on Android', () => {
    // A library that hashed or replaced the nonce would make every token's
    // nonce claim differ from the attempt's, and every native attempt
    // `unavailable`, with no other test failing.
    const packageDir = dirname(createRequire(import.meta.url).resolve('react-native-nitro-google-signin/package.json'));
    const swift = readFileSync(join(packageDir, 'ios/HybridNitroGoogleSignin.swift'), 'utf8');
    const kotlin = readFileSync(
      join(packageDir, 'android/src/main/java/com/nitrogooglesignin/GoogleSignInController.kt'),
      'utf8',
    );
    expect(swift).toMatch(
      /private static func resolveNonce\(_ configured: String\?\) -> String \{\s*if let configured, !configured\.isEmpty \{\s*return configured\s*\}/,
    );
    expect(swift).toContain('let nonce = Self.resolveNonce(configuredNonce)');
    expect(kotlin).toMatch(/private fun resolveNonce\(\): String =\s*configuredNonce\?\.takeIf \{ it\.isNotEmpty\(\) \} \?: generateNonce\(\)/);
    expect(kotlin.match(/\.setNonce\(resolveNonce\(\)\)/g)?.length).toBe(2);
  });

  it("the response literals: 'success', 'noSavedCredentialFound', 'cancelled'", () => {
    expect(library.OneTapResponseTypes).toEqual({
      success: 'success',
      noSavedCredentialFound: 'noSavedCredentialFound',
      cancelled: 'cancelled',
    });
    expect(library.isCancelledResponse({ type: 'cancelled', data: null } as never)).toBe(true);
    expect(library.isCancelledResponse({ type: 'success', data: {} } as never)).toBe(false);
    expect(library.isSuccessResponse({ type: 'success', data: { idToken: 't' } } as never)).toBe(true);
    expect(library.isSuccessResponse({ type: 'success', data: null } as never)).toBe(false);
    expect(library.isSuccessResponse({ type: 'noSavedCredentialFound', data: null } as never)).toBe(false);
  });

  it('the cancel code is SIGN_IN_CANCELLED, and a native rejection carries it as `code`', async () => {
    expect(library.statusCodes.SIGN_IN_CANCELLED).toBe('SIGN_IN_CANCELLED');
    hybrid.createAccount.mockRejectedValueOnce(new Error('[SIGN_IN_CANCELLED] The user canceled the sign-in flow.'));
    await expect(library.GoogleOneTapSignIn.createAccount()).rejects.toMatchObject({ code: 'SIGN_IN_CANCELLED' });
  });

  it('a native error without a recognised code keeps no cancel code (the adapter shows unavailable)', async () => {
    hybrid.signIn.mockRejectedValueOnce(new Error('user cancelled, but no code prefix'));
    await expect(library.GoogleOneTapSignIn.signIn()).rejects.not.toHaveProperty('code', 'SIGN_IN_CANCELLED');
  });
});
