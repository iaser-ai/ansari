// Which ID-token providers this deployment offers, and the audiences each
// accepts (#466, spec section 2). Pure: the env goes in, the configuration and
// any boot warning come out; createAuth() logs the warnings.
import type { AuthEnv } from '../env';

/** What a client id is to Ansari; the role line (role-log.ts) reports it, never the id. */
export type ClientRole = 'web' | 'ios' | 'android';

export type GoogleConfig = {
  /** The Web client id: better-auth's primary client id, first in `audiences`. */
  webClientId: string;
  /** Web, then iOS, then Android; trimmed, no blanks, no duplicates. */
  audiences: string[];
  /** Each accepted client id and its role, for the `azp` rule and the role line. */
  roles: ReadonlyMap<string, ClientRole>;
};

export type AppleConfig = {
  /** Bundle ids, then the Services ID; trimmed, no blanks, no duplicates. */
  audiences: string[];
};

export type SocialConfig = {
  google: GoogleConfig | null;
  apple: AppleConfig | null;
  /** One line per half-configured provider, naming only the missing variable. */
  warnings: string[];
};

type SocialEnv = Pick<
  AuthEnv,
  'GOOGLE_CLIENT_ID' | 'GOOGLE_IOS_CLIENT_ID' | 'GOOGLE_ANDROID_CLIENT_ID' | 'APPLE_CLIENT_ID' | 'APPLE_APP_BUNDLE_IDENTIFIER'
>;

/**
 * Google is offered when GOOGLE_CLIENT_ID is set. A native id without it is a
 * half configuration: Google stays off and one warning names the variable.
 * Apple is offered when either of its variables is set, so it cannot be half
 * configured for sign-in.
 */
export function resolveSocialConfig(env: SocialEnv): SocialConfig {
  const warnings: string[] = [];

  let google: GoogleConfig | null = null;
  if (env.GOOGLE_CLIENT_ID) {
    const roles = new Map<string, ClientRole>();
    const add = (id: string, role: ClientRole) => {
      if (!roles.has(id)) roles.set(id, role);
    };
    add(env.GOOGLE_CLIENT_ID, 'web');
    env.GOOGLE_IOS_CLIENT_ID.forEach((id) => add(id, 'ios'));
    env.GOOGLE_ANDROID_CLIENT_ID.forEach((id) => add(id, 'android'));
    google = { webClientId: env.GOOGLE_CLIENT_ID, audiences: [...roles.keys()], roles };
  } else if (env.GOOGLE_IOS_CLIENT_ID.length > 0 || env.GOOGLE_ANDROID_CLIENT_ID.length > 0) {
    warnings.push('Google sign-in is off: GOOGLE_CLIENT_ID is not set.');
  }

  const appleAudiences = [
    ...new Set([...env.APPLE_APP_BUNDLE_IDENTIFIER, ...(env.APPLE_CLIENT_ID ? [env.APPLE_CLIENT_ID] : [])]),
  ];
  const apple: AppleConfig | null = appleAudiences.length > 0 ? { audiences: appleAudiences } : null;

  return { google, apple, warnings };
}
