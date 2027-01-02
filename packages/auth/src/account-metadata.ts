// The shape of `auth.account.metadata` (#637): records and annotations about an
// outside identity. One key per use, each with its own schema. Nothing reads or
// writes the column's JSON except through this module, which validates.
//
// Rules:
//   - Nothing the system decides on lives here. Identity, role, ban and limits
//     stay in real columns with real constraints. An account is found by
//     `account_id` alone: no lookup, sign-in or remap matches on the history.
//   - It never leaves the service: not in a response, a session or a token
//     (`account.additionalFields` in index.ts declares it `returned: false`).
//   - It can hold identifiers, so it is never logged or sent to Sentry, whole or
//     in part. An error about it carries a name and a code, never content.
//   - It goes with the row: deleting the account deletes it.
//   - What is stored must stay readable. The reader validates old rows with
//     today's schema, so reasons may only be added, never renamed or removed,
//     and the history's cap may only rise.
import { sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';

import { account } from './schema';

/**
 * Why an identity changed in place. The one list: the history's schema uses it,
 * and whatever decides that a change may move an account must use it too, so a
 * reason that may move an account can always be recorded. Add only: a stored
 * row keeps its reason for good.
 *
 * The WhatsApp reasons are the two values Meta documents for `system.type`,
 * spelled as there (read 2026-12-31):
 * https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages/system
 */
export const IDENTITY_CHANGE_REASONS = ['user_changed_number', 'user_changed_user_id'] as const;
export type IdentityChangeReason = (typeof IDENTITY_CHANGE_REASONS)[number];

/** The history keeps this many entries; the oldest is dropped. It may rise, never fall. */
export const IDENTITY_HISTORY_LIMIT = 10;

const identityChange = z.strictObject({
  /** The `account_id` the row held before the change, in plain text like the current one. */
  previous_id: z.string().min(1),
  /** UTC, as `Date.toISOString()` writes it. */
  changed_at: z.iso.datetime(),
  reason: z.enum(IDENTITY_CHANGE_REASONS),
});
export type IdentityChange = z.infer<typeof identityChange>;

/** Every section, each optional. A key this version does not know is ignored on read and kept on write. */
const accountMetadata = z.object({
  /** Newest last. */
  identity_history: z.array(identityChange).max(IDENTITY_HISTORY_LIMIT).optional(),
});

/** Names no content and has no `cause`: the value it refuses can hold identifiers. */
export class InvalidAccountMetadataError extends Error {
  readonly code = 'INVALID_ACCOUNT_METADATA';

  constructor() {
    super('Account metadata does not have the expected shape');
    this.name = 'InvalidAccountMetadataError';
  }
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new InvalidAccountMetadataError();
  return result.data;
}

/**
 * The new `metadata` value with `change` appended to the history, for the same
 * `UPDATE` of `auth.account` that sets the new `account_id`:
 *
 *   .update(account).set({ accountId: next, metadata: withIdentityChange({ … }) })
 *
 * Postgres computes it from the row being updated, so there is no read first and
 * no entry lost between two updates. Other sections are kept. Stored metadata
 * that is not an object, or a stored history that is not a list, fails the
 * statement, so the account does not move either.
 */
export function withIdentityChange(change: IdentityChange): SQL {
  const entry = JSON.stringify([parse(identityChange, change)]);
  // `strict` raises on anything but a list, where `||` alone would wrap it in one.
  const stored = sql`jsonb_path_query_array(coalesce(${account.metadata} -> 'identity_history', '[]'::jsonb), 'strict $[*]')`;
  const history = sql`${stored} || ${entry}::jsonb`;
  const newest = sql.raw(`'$[last - ${IDENTITY_HISTORY_LIMIT - 1} to last]'`);
  return sql`jsonb_set(coalesce(${account.metadata}, '{}'::jsonb), '{identity_history}', jsonb_path_query_array(${history}, ${newest}))`;
}

/** An account row's identity changes, newest last; empty when none is recorded. Throws `InvalidAccountMetadataError`. */
export function identityHistory(row: Pick<typeof account.$inferSelect, 'metadata'>): IdentityChange[] {
  if (row.metadata === null) return [];
  return parse(accountMetadata, row.metadata).identity_history ?? [];
}
