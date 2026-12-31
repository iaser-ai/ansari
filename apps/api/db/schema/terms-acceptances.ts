import { pgTable, uuid, text, timestamp, unique } from 'drizzle-orm/pg-core';
import { users } from './users';

// The record of who agreed to which version of the terms, and when (#484).
// Append-only: a row is written once, never updated, and removed only with
// its account. Recorded, not enforced: no other route reads this table.
export const termsAcceptances = pgTable('terms_acceptances', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  // The server's own version (lib/terms/version.ts), never one a client sent.
  termsVersion: text('terms_version').notNull(),
  acceptedAt: timestamp('accepted_at', { withTimezone: true }).defaultNow().notNull(),
  // The client id from getClientId: NULL when absent, 'invalid' when malformed.
  client: text('client'),
}, (table) => [
  unique('terms_acceptances_user_id_terms_version_unique').on(table.userId, table.termsVersion),
]);

export type TermsAcceptance = typeof termsAcceptances.$inferSelect;
