/**
 * The DELETE answered 401: this device's session was already dead. Either
 * the account is deleted (an earlier confirm committed and its response was
 * lost) or the session ended. The local session has been ended either way.
 *
 * `message` is the English text; `copy.key` names it in the catalogue (#499),
 * and `lib/auth/copy-keys.test.ts` checks the two agree.
 */
export class AccountSessionEndedError extends Error {
  readonly name = 'AccountSessionEndedError';
  readonly copy = { key: 'account:errorSessionEnded' } as const;
  constructor() {
    super('Your session has ended.');
  }
}

/**
 * Minting a fresh JWT before the DELETE failed transiently (a 429, a 5xx, a
 * network error). Nothing was sent, so the account certainly still exists,
 * and the session is kept: the page offers a plain retry.
 */
export class AccountDeleteNotSentError extends Error {
  readonly name = 'AccountDeleteNotSentError';
  readonly copy = { key: 'account:errorNotSent' } as const;
  constructor() {
    super("We couldn't reach Ansari, so nothing was deleted. Try again.");
  }
}

/**
 * The device's storage cannot be used: no `localStorage` (a locked-down
 * browser), a full one, or a phone's Keychain or Keystore failing. Raised by `lib/auth/store.ts`; the sign-in sheet shows it.
 */
export class StorageUnavailableError extends Error {
  readonly name = 'StorageUnavailableError';
  readonly copy = { key: 'errors:storageUnavailable' } as const;
  constructor() {
    super('Local storage is unavailable; the session cannot be saved.');
  }
}

/**
 * A request made for somebody who is no longer the one signed in: it was not
 * sent, on purpose (#535). Nobody is shown the text. A question goes back to
 * where it can be asked again, as whoever is signed in then.
 */
export class AnotherHolderError extends Error {
  readonly name = 'AnotherHolderError';
  constructor() {
    super('request:another-holder');
  }
}
