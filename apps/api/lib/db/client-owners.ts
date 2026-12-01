import { clientSystemAccount } from '@/lib/auth/system-accounts';
import { getOrCreateSystemUser } from './users';

// Owner ids by client id. Bounded: a client id exists only for an issued key,
// but the map is cleared whole past the cap rather than trusted to stay small.
const ownerIds = new Map<string, string>();
const MAX_OWNER_IDS = 1000;

/**
 * The id of the system user that owns the threads of the API client
 * `clientId` (#441, Amendment A2): one per client id, resolved by
 * `system_key` and created on first use; concurrent first requests resolve to
 * one row (`getOrCreateSystemUser`). `clientId` must be a verified key's
 * client id, as apps/auth returned it: nothing from a request may be passed
 * here. Anything that is not a valid client id throws.
 */
export async function clientOwnerId(clientId: string): Promise<string> {
  const cached = ownerIds.get(clientId);
  if (cached) return cached;
  const user = await getOrCreateSystemUser(clientSystemAccount(clientId));
  if (ownerIds.size >= MAX_OWNER_IDS) ownerIds.clear();
  ownerIds.set(clientId, user.id);
  return user.id;
}

/** Forget every cached owner id. Used in tests. */
export function resetClientOwners(): void {
  ownerIds.clear();
}
