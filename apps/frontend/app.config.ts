import { createRequire } from 'node:module';

import type { ConfigContext, ExpoConfig } from 'expo/config';
import { withAndroidManifest, withEntitlementsPlist, withPodfile, type ConfigPlugin } from 'expo/config-plugins';

import { ENVIRONMENTS, isDsn, isEnvironment } from './lib/sentry/dsn';
import { sourcesHash } from './plugins/with-crash-reporting';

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

/**
 * The Podfile lines react-native-nitro-google-signin's own plugin adds
 * (modular headers for the pods GoogleSignIn pulls in, needed with Expo's
 * static CocoaPods). The library is autolinked into every iOS build, but
 * its plugin runs only with an iOS client id, because it throws without the
 * URL scheme. So without an id this config adds the same lines, under the
 * same tag and anchor, through the same Expo helper. The generated block is
 * identical either way (app.config.test.ts runs prebuild for each case, and
 * pins these values against the installed plugin).
 */
export const GOOGLE_SIGN_IN_PODS_TAG = 'react-native-nitro-google-signin-google-pods';
export const GOOGLE_SIGN_IN_PODS = `  pod 'AppCheckCore', :modular_headers => true
  pod 'GoogleUtilities', :modular_headers => true
  pod 'RecaptchaInterop', :modular_headers => true`;

type MergeContents = (options: {
  tag: string;
  src: string;
  newSrc: string;
  anchor: RegExp;
  offset: number;
  comment: string;
}) => { contents: string; didMerge: boolean; didClear: boolean };

const withGoogleSignInPods: ConfigPlugin = (config) =>
  withPodfile(config, (mod) => {
    // Expo's own helper, at the path the library's plugin uses. It is not in
    // this app's dependencies, so it is reached through Expo's.
    const fromExpo = createRequire(require.resolve('expo/package.json'));
    const { mergeContents } = fromExpo('@expo/config-plugins/build/utils/generateCode') as {
      mergeContents: MergeContents;
    };
    const result = mergeContents({
      tag: GOOGLE_SIGN_IN_PODS_TAG,
      src: mod.modResults.contents,
      newSrc: GOOGLE_SIGN_IN_PODS,
      anchor: /use_native_modules/,
      offset: 0,
      comment: '#',
    });
    if (result.didMerge || result.didClear) mod.modResults.contents = result.contents;
    return mod;
  });

/** Removes the Sign in with Apple entitlement from the iOS build. */
const withoutAppleSignInEntitlement: ConfigPlugin = (config) =>
  withEntitlementsPlist(config, (mod) => {
    delete mod.modResults[APPLE_SIGN_IN_ENTITLEMENT];
    return mod;
  });

/**
 * `android:supportsRtl="true"` on the application (#499). app.json declares
 * expo-localization with `supportsRTL: false`, so the device's language can
 * never flip the layout on its own: the app decides, by `forceRTL`. But that
 * plugin also writes `android:supportsRtl="false"` into the manifest, and
 * without `"true"` there Android mirrors nothing, `forceRTL` included. This
 * sets it back. It is applied here, before app.json's plugins, and Expo runs
 * the most recently registered mod first, so this one runs after
 * expo-localization's (app.config.test.ts pins the generated manifest).
 */
const withAndroidSupportsRtl: ConfigPlugin = (config) =>
  withAndroidManifest(config, (mod) => {
    for (const application of mod.modResults.manifest.application ?? []) {
      application.$['android:supportsRtl'] = 'true';
    }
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

/**
 * Crash reporting (#534), only with EXPO_PUBLIC_SENTRY_DSN_NATIVE: our plugin
 * starts the native SDK, and the SDK's own uploads what makes a report
 * readable. A wrong value fails the build and is not printed. Everything in
 * these properties is part of the fingerprint.
 */
function crashReportingPlugins(): NonNullable<ExpoConfig['plugins']> {
  const dsn = trimmed(process.env.EXPO_PUBLIC_SENTRY_DSN_NATIVE);
  if (!dsn) return [];
  if (!isDsn(dsn)) throw new Error('EXPO_PUBLIC_SENTRY_DSN_NATIVE is not a Sentry DSN.');
  const environment = trimmed(process.env.EXPO_PUBLIC_ENVIRONMENT) ?? '';
  if (!isEnvironment(environment)) {
    throw new Error(
      `With EXPO_PUBLIC_SENTRY_DSN_NATIVE set, EXPO_PUBLIC_ENVIRONMENT must be one of: ${ENVIRONMENTS.join(', ')}.`,
    );
  }
  return [
    ['./plugins/with-crash-reporting', { dsn, environment, sources: sourcesHash() }],
    ['@sentry/react-native/expo', { organization: 'ansari-project-llc', project: 'ansari-app' }],
  ];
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
  plugins.push(...crashReportingPlugins());
  const resolved = {
    ...config,
    plugins,
    ios: { ...config.ios, ...(appleSignIn ? { usesAppleSignIn: true } : {}) },
  } as ExpoConfig;
  const withRtl = withAndroidSupportsRtl(resolved);
  const withPods = iosClientId ? withRtl : withGoogleSignInPods(withRtl);
  return appleSignIn ? withPods : withoutAppleSignInEntitlement(withPods);
};
