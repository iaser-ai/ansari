// The boot assertion (spec 329, the #165 class: code shipped before its
// migration). Before listen(), apps/auth checks the schema its code needs:
// the `auth.apikey` relation and `unique(provider_id, account_id)` on
// `auth.account`, both from migration 0001, and `auth.account.metadata` from
// 0002 (#637), without which every sign-in fails.
//
// It refuses to start ONLY on a definite answer that one is missing: Postgres
// 42P01 for a relation, 42703 for the column, or no row in the catalog for
// the constraint. Any
// other failure (the database unreachable, a timeout) lets the service start
// as it always has, with /health reporting the database: a blip at deploy must
// not become a crash loop that takes sign-in down with it. Every log line is
// `{name, code}` only.
//
// `assertVerificationTable` (#483) is a check of its own, only with the
// verification rule on. assertSchema lets the service start at the first check
// without a definite answer, and that is when this one has to ask again.
import { emailVerification, hasAuthUniqueConstraint, redactError, schema, type Db } from '@ansari/auth';

import { flushSentry } from './alerts';
import type { ReportServerError } from './server-errors';

const UNDEFINED_TABLE = '42P01';
const UNDEFINED_COLUMN = '42703';
const PERMISSION_DENIED = '42501';

/** The constraint migration 0001 adds (packages/auth `schema.ts`): one user per BSUID. */
export const BSUID_CONSTRAINT = 'account_provider_id_account_id_unique';
const BSUID_CONSTRAINT_TABLE = 'account';
const BSUID_CONSTRAINT_COLUMNS = ['provider_id', 'account_id'] as const;

export const SCHEMA_MISSING_MESSAGE = 'auth boot: schema missing, refusing to start (apply migration 0001 first)';
export const COLUMN_MISSING_MESSAGE = 'auth boot: schema missing, refusing to start (apply migration 0002 first)';
export const SCHEMA_UNCHECKED_MESSAGE = 'auth boot: schema check failed, starting anyway';

function codeOf(err: unknown): unknown {
  return err instanceof Error ? redactError(err).code : undefined;
}

const meta = (err: unknown) => (err instanceof Error ? redactError(err) : { name: 'unknown' });

/** True when apps/auth may start: the schema is there, or the database gave no definite answer. */
export async function assertSchema(db: Db): Promise<boolean> {
  try {
    await db.select({ id: schema.apikey.id }).from(schema.apikey).limit(1);
  } catch (err) {
    if (codeOf(err) === UNDEFINED_TABLE) {
      console.error(SCHEMA_MISSING_MESSAGE, meta(err));
      return false;
    }
    console.error(SCHEMA_UNCHECKED_MESSAGE, meta(err));
    return true;
  }
  try {
    if (!(await hasAuthUniqueConstraint(db, BSUID_CONSTRAINT_TABLE, BSUID_CONSTRAINT, BSUID_CONSTRAINT_COLUMNS))) {
      console.error(SCHEMA_MISSING_MESSAGE, { name: 'MissingConstraint', code: BSUID_CONSTRAINT });
      return false;
    }
  } catch (err) {
    console.error(SCHEMA_UNCHECKED_MESSAGE, meta(err));
    return true;
  }
  // Last, so that its failure can never skip the checks above.
  try {
    // No row is read: the column's content never leaves the database here.
    await db.select({ metadata: schema.account.metadata }).from(schema.account).limit(0);
    return true;
  } catch (err) {
    const code = codeOf(err);
    if (code === UNDEFINED_COLUMN || code === UNDEFINED_TABLE) {
      console.error(code === UNDEFINED_COLUMN ? COLUMN_MISSING_MESSAGE : SCHEMA_MISSING_MESSAGE, meta(err));
      return false;
    }
    console.error(SCHEMA_UNCHECKED_MESSAGE, meta(err));
    return true;
  }
}

export const VERIFICATION_TABLE = 'verification-table';
export const VERIFICATION_TABLE_MISSING_MESSAGE =
  'auth boot: email verification is on and its table is missing, refusing to start (apply migration 0003 first)';
export const VERIFICATION_TABLE_MISSING_LATER_MESSAGE =
  'auth: email verification is on and its table is missing (apply migration 0003); the service goes on';
export const VERIFICATION_TABLE_DENIED_MESSAGE = 'auth: the email verification table may not be read; the service goes on';
export const VERIFICATION_TABLE_UNCHECKED_MESSAGE = 'auth: email verification table check failed, asking again later';

/** How long until an unanswered check is made again. */
export const VERIFICATION_TABLE_RETRY_MS = 30_000;

export type VerificationTableOptions = {
  /** EMAIL_VERIFICATION_REQUIRED; with false nothing is checked. */
  required: boolean;
  /** The service's one reporter: logs `{name, code}` and sends to Sentry. */
  report: ReportServerError;
  /** Waits until what was reported has left the process. */
  flush?: () => Promise<unknown>;
};

/**
 * With the verification rule on, is migration 0003's table there? The service
 * never reads it: it stands for the migration, without which copied accounts
 * keep a mark nobody earned and guests made before it are asked for a code.
 *
 * False only when the database says at start that the table is missing; that is
 * reported and flushed first, so that it is seen even if the host stops trying.
 * Without a definite answer the service starts, and the check is made again
 * until there is one. Missing then is reported once and the service goes on:
 * stopping would take all sign-in down.
 */
export async function assertVerificationTable(
  db: Db,
  { required, report, flush = flushSentry }: VerificationTableOptions
): Promise<boolean> {
  if (!required) return true;

  const check = async (missingMessage: string): Promise<'settled' | 'missing' | 'unknown'> => {
    try {
      await emailVerification.probeClearedTable(db);
      return 'settled';
    } catch (err) {
      const code = codeOf(err);
      if (code === UNDEFINED_TABLE) {
        report(VERIFICATION_TABLE, err, missingMessage);
        return 'missing';
      }
      if (code === PERMISSION_DENIED) {
        report(VERIFICATION_TABLE, err, VERIFICATION_TABLE_DENIED_MESSAGE);
        return 'settled';
      }
      console.error(VERIFICATION_TABLE_UNCHECKED_MESSAGE, meta(err));
      return 'unknown';
    }
  };
  const askAgain = () => {
    setTimeout(() => {
      void check(VERIFICATION_TABLE_MISSING_LATER_MESSAGE).then((answer) => {
        if (answer === 'unknown') askAgain();
      });
    }, VERIFICATION_TABLE_RETRY_MS).unref();
  };

  const answer = await check(VERIFICATION_TABLE_MISSING_MESSAGE);
  if (answer === 'missing') {
    await flush();
    return false;
  }
  if (answer === 'unknown') askAgain();
  return true;
}
