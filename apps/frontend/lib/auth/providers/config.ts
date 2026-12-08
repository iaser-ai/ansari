/**
 * Which provider buttons the sign-in sheet offers (#466, spec section 5).
 *
 * The four ids are public identifiers, inlined at build time, so each is
 * read with a static `process.env.EXPO_PUBLIC_*` access (a dynamic one is
 * never inlined). Every value is trimmed, and blank counts as unset. There is
 * no default id: a provider whose id is unset is not offered.
 *
 * | Button | Web                                         | iOS                                              | Android        |
 * |--------|---------------------------------------------|--------------------------------------------------|----------------|
 * | Apple  | APPLE_SERVICES_ID, on an https origin       | APPLE_SIGN_IN is `true`                          | never          |
 * | Google | GOOGLE_WEB_CLIENT_ID                        | GOOGLE_WEB_CLIENT_ID and GOOGLE_IOS_CLIENT_ID, and Apple renders | GOOGLE_WEB_CLIENT_ID |
 *
 * These decide whether a button is offered and nothing else.
 */

export interface ProviderEnv {
  googleWebClientId?: string;
  googleIosClientId?: string;
  appleServicesId?: string;
  appleSignIn?: string;
}

export interface ProviderIds {
  googleWebClientId: string | null;
  googleIosClientId: string | null;
  appleServicesId: string | null;
  appleSignIn: boolean;
}

export interface OfferedProviders {
  apple: boolean;
  google: boolean;
}

/** A trimmed value, or null when unset or blank. */
export function trimmedId(value: string | undefined | null): string | null {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return trimmed ? trimmed : null;
}

/** The build's values, read statically so the bundler inlines them. */
export function buildProviderEnv(): ProviderEnv {
  return {
    googleWebClientId: process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID,
    googleIosClientId: process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID,
    appleServicesId: process.env.EXPO_PUBLIC_APPLE_SERVICES_ID,
    appleSignIn: process.env.EXPO_PUBLIC_APPLE_SIGN_IN,
  };
}

export function providerIds(env: ProviderEnv = buildProviderEnv()): ProviderIds {
  return {
    googleWebClientId: trimmedId(env.googleWebClientId),
    googleIosClientId: trimmedId(env.googleIosClientId),
    appleServicesId: trimmedId(env.appleServicesId),
    appleSignIn: trimmedId(env.appleSignIn) === 'true',
  };
}

export interface PlatformInfo {
  os: string;
  /** The page's protocol on the web (`location.protocol`), e.g. `https:`. */
  protocol?: string;
}

/** The button table above. */
export function offeredProviders(ids: ProviderIds, platform: PlatformInfo): OfferedProviders {
  if (platform.os === 'web') {
    return {
      // Apple JS accepts only registered https origins.
      apple: ids.appleServicesId !== null && platform.protocol === 'https:',
      google: ids.googleWebClientId !== null,
    };
  }
  if (platform.os === 'ios') {
    const apple = ids.appleSignIn;
    return {
      apple,
      // Guideline 4.8: on iOS, Google never renders without Apple.
      google: apple && ids.googleWebClientId !== null && ids.googleIosClientId !== null,
    };
  }
  if (platform.os === 'android') {
    return { apple: false, google: ids.googleWebClientId !== null };
  }
  return { apple: false, google: false };
}
