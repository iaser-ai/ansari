// The guest rule in SQL (#483), from the pattern `isGuestAddress` uses. The
// function and this condition are run over one table of addresses by
// tests/unit/guest.test.ts.
import { GUEST_ADDRESS_PATTERN } from '@ansari/types/guest-address';
import { sql, type SQL, type SQLWrapper } from 'drizzle-orm';

/** The condition "`column` holds a guest address"; only `A-Z` are lower-cased, as in `isGuestAddress`. */
export function guestAddressSql(column: SQLWrapper): SQL<boolean> {
  return sql<boolean>`translate(${column}, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz') ~ ${GUEST_ADDRESS_PATTERN}`;
}
