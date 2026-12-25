import type React from 'react';

import type { WaitEnd } from './window-return';

/**
 * What a provider sign-in attempt can end in, on every platform (#466,
 * spec section 3). A provider module returns one of these and never throws.
 *
 * - `token`: the provider's ID token and this attempt's nonce, ready to post.
 * - `canceled`: the person dismissed the provider's sheet, recognised only
 *   by the provider's own cancel signal. The app shows nothing.
 * - `unavailable`: anything else before a token exists. The app shows one
 *   fixed line, and email stays usable.
 */
export type ProviderName = 'google' | 'apple';

/** Apple's first-authorization name, cleaned (`cleanName`). */
export interface ProviderUserName {
  firstName?: string;
  lastName?: string;
}

/** Exactly what the app posts as `idToken` (S9): nothing else can be sent. */
export interface ProviderIdToken {
  token: string;
  /** Required: a request without a nonce cannot be built. */
  nonce: string;
  user?: { name: ProviderUserName };
}

export type ProviderResult =
  | ({ kind: 'token' } & ProviderIdToken)
  | { kind: 'canceled' }
  | { kind: 'unavailable' };

export const CANCELED: ProviderResult = { kind: 'canceled' };
export const UNAVAILABLE: ProviderResult = { kind: 'unavailable' };

/** S2's limit on each name part. */
export const NAME_PART_MAX = 100;

function cleanPart(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > NAME_PART_MAX) return undefined;
  return trimmed;
}

/**
 * The name a provider returned, as the server may receive it (spec section
 * 7(b)): each part trimmed; a blank part, or one longer than S2's 100
 * characters, dropped rather than sent, so it can never fail the sign-in.
 * Only `firstName` and `lastName` are read. Undefined when nothing is left.
 */
export function cleanName(
  name: { firstName?: unknown; lastName?: unknown } | null | undefined,
): { name: ProviderUserName } | undefined {
  if (!name || typeof name !== 'object') return undefined;
  const firstName = cleanPart(name.firstName);
  const lastName = cleanPart(name.lastName);
  if (firstName === undefined && lastName === undefined) return undefined;
  return {
    name: {
      ...(firstName === undefined ? {} : { firstName }),
      ...(lastName === undefined ? {} : { lastName }),
    },
  };
}

/** What the sheet hands Google's own rendered button on the web. */
export interface GoogleRenderedButtonProps {
  /** The trimmed web client id. */
  clientId: string;
  /** Another attempt is in flight: the button takes no clicks. */
  disabled: boolean;
  /** The button was clicked: Google's window was asked for, and may be blocked. */
  onAttemptStart(): void;
  /**
   * The wait is over with no credential (`watchReturn`). Google's window may
   * still be open, so a credential can still follow.
   */
  onAttemptEnd(reason: WaitEnd): void;
  /** A credential arrived, with the nonce this attempt was initialised with. */
  onCredential(idToken: ProviderIdToken): void;
  /** The script failed to load, or Google's library failed to initialise. */
  onUnavailable(): void;
}

/**
 * How Google reaches the sheet. Native Google is promise-shaped, like Apple:
 * the sheet's own button starts an attempt and awaits its result. On the web
 * Google's library draws and owns the button and supplies only a credential
 * callback, so the sheet mounts that button instead (spec section 4).
 */
export type GoogleSignIn =
  | {
      kind: 'promise';
      start(ids: import('./config').ProviderIds): Promise<ProviderResult>;
    }
  | {
      kind: 'rendered';
      Button: (props: GoogleRenderedButtonProps) => React.ReactElement | null;
    };
