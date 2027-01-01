/**
 * The one rule for a guest address (#483): an app's throwaway account, made
 * with an address nobody reads. apps/frontend makes `guest_<10>@ansari.chat`
 * (`lib/auth/guest.ts`), as the old website does; the 3.x app makes
 * `guest_<10>@askansari.ai`.
 *
 * Such an account is stored as verified, so that it is never asked for a code.
 * Anyone can claim one of these addresses, so the mark of a guest address is
 * never proof of anything.
 *
 * It lives here because apps/api needs it and may not import `@ansari/auth`.
 * Its SQL form, built from the same pattern, is `guestAddressSql`
 * (packages/auth `src/guest.ts`).
 */
export const GUEST_ADDRESS_PATTERN = '^guest_[a-z0-9]{10}@(ansari[.]chat|askansari[.]ai)$';

const GUEST_ADDRESS = new RegExp(GUEST_ADDRESS_PATTERN);

/**
 * True when `email` is exactly a guest address, in any case. Only `A-Z` are
 * lower-cased: `toLowerCase()` turns the Kelvin sign into a `k`, so a
 * look-alike would pass.
 */
export function isGuestAddress(email: string): boolean {
  return GUEST_ADDRESS.test(email.replace(/[A-Z]/g, (letter) => letter.toLowerCase()));
}
