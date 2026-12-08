import type { ConfigContext, ExpoConfig } from 'expo/config';
import { withEntitlementsPlist, type ConfigPlugin } from 'expo/config-plugins';

/**
 * The app config (#466): `app.json`, which Expo passes in as `config`, with
 * additions only. Native sign-in needs two build-time values:
 * - EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID: Google's iOS client id. Its reversed
 *   form is the URL scheme the Google SDK needs in the binary; without it the
 *   SDK raises an exception JavaScript cannot catch. Trimmed; blank is unset.
 * - EXPO_PUBLIC_APPLE_SIGN_IN: `true` turns on Sign in with Apple on iOS.
 * Guideline 4.8: an iOS build never offers Google without Apple, so a Google
 * iOS client id without EXPO_PUBLIC_APPLE_SIGN_IN=true fails the build.
 *
 * Expo applies expo-apple-authentication's own config plugin whenever the
 * package is installed, and that plugin adds the Sign in with Apple
 * entitlement unconditionally. So without EXPO_PUBLIC_APPLE_SIGN_IN=true this
 * config removes the entitlement again, and a build without Apple (a
 * self-hosted one) needs no Apple capability (app.config.test.ts pins both).
 */
export const APPLE_SIGN_IN_ENTITLEMENT = 'com.apple.developer.applesignin';

/** Removes the Sign in with Apple entitlement from the iOS build. */
const withoutAppleSignInEntitlement: ConfigPlugin = (config) =>
  withEntitlementsPlist(config, (mod) => {
    delete mod.modResults[APPLE_SIGN_IN_ENTITLEMENT];
    return mod;
  });
const GOOGLE_SUFFIX = '.apps.googleusercontent.com';

const trimmed = (value: string | undefined): string | null => {
  const out = (value ?? '').trim();
  return out ? out : null;
};

/** `123-abc.apps.googleusercontent.com` → `com.googleusercontent.apps.123-abc`. */
export function reversedClientId(clientId: string): string {
  if (!clientId.endsWith(GOOGLE_SUFFIX) || clientId.length === GOOGLE_SUFFIX.length) {
    throw new Error(`EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID is not a Google client id (…${GOOGLE_SUFFIX}).`);
  }
  return `com.googleusercontent.apps.${clientId.slice(0, -GOOGLE_SUFFIX.length)}`;
}

export default ({ config }: ConfigContext): ExpoConfig => {
  const iosClientId = trimmed(process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID);
  const appleSignIn = trimmed(process.env.EXPO_PUBLIC_APPLE_SIGN_IN) === 'true';
  if (iosClientId && !appleSignIn) {
    throw new Error(
      'EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID is set but EXPO_PUBLIC_APPLE_SIGN_IN is not `true`: ' +
        'an iOS build never offers Google without Apple (App Store Review Guideline 4.8).',
    );
  }
  const plugins: NonNullable<ExpoConfig['plugins']> = [...(config.plugins ?? [])];
  if (appleSignIn) plugins.push('expo-apple-authentication');
  if (iosClientId) {
    plugins.push(['react-native-nitro-google-signin', { iosUrlScheme: reversedClientId(iosClientId) }]);
  }
  const resolved = {
    ...config,
    plugins,
    ios: { ...config.ios, ...(appleSignIn ? { usesAppleSignIn: true } : {}) },
  } as ExpoConfig;
  return appleSignIn ? resolved : withoutAppleSignInEntitlement(resolved);
};
