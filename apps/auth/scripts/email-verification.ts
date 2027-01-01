/**
 * Email verification, the operator's commands (#483). It runs against the AUTH
 * database, in the service's own shell, where `DATABASE_URL` and
 * `EMAIL_VERIFICATION_REQUIRED` are the service's.
 *
 * Usage (from apps/auth/; in the service's image, `./node_modules/.bin/tsx` for `pnpm exec tsx`, see the Dockerfile):
 *   pnpm exec tsx scripts/email-verification.ts mark-guests                          mark guest addresses made without the mark; any number of times
 *   pnpm exec tsx scripts/email-verification.ts status                               is migration 0003 applied, and how many accounts it cleared; read-only
 *   pnpm exec tsx scripts/email-verification.ts end-sessions                         count the live sessions of unverified password-only accounts; read-only
 *   pnpm exec tsx scripts/email-verification.ts end-sessions --confirm [--limit <n>] end them, of at most <n> accounts
 *
 * `status` exits 1 when the table is missing: turn the rule on only after it
 * has said that the table is there. `end-sessions --confirm` is refused unless
 * the setting is literally `true`: with the rule off, new sessions of this kind
 * are made all the time. The number of accounts `end-sessions` shows is the one
 * to hold against the mail service's daily limit: each of them is sent a code
 * at the next log-in. A JWT already issued works for up to 15 minutes more.
 */
import 'dotenv/config';
import { createDb, emailVerification, redactError, type Db } from '@ansari/auth';

export type EmailVerificationCommand =
  | { kind: 'mark-guests' }
  | { kind: 'status' }
  | { kind: 'count-sessions' }
  | { kind: 'end-sessions'; limit?: number };

const SCRIPT = 'pnpm exec tsx scripts/email-verification.ts';

export const USAGE = [
  `Usage: ${SCRIPT} mark-guests`,
  `       ${SCRIPT} status`,
  `       ${SCRIPT} end-sessions [--confirm [--limit <accounts>]]`,
].join('\n');

export function parseArgs(argv: readonly string[]): EmailVerificationCommand | null {
  const [command, ...rest] = argv;
  if (command === 'mark-guests' || command === 'status') return rest.length === 0 ? { kind: command } : null;
  if (command !== 'end-sessions') return null;
  if (rest.length === 0) return { kind: 'count-sessions' };
  const [confirm, flag, value, ...more] = rest;
  if (confirm !== '--confirm' || more.length > 0) return null;
  if (flag === undefined) return { kind: 'end-sessions' };
  if (flag !== '--limit' || !/^[1-9]\d{0,8}$/.test(value ?? '')) return null;
  return { kind: 'end-sessions', limit: Number(value) };
}

export type EmailVerificationResult = { lines: string[]; exitCode: number };

const UNDEFINED_TABLE = '42P01';

/** Runs one command. `setting` is EMAIL_VERIFICATION_REQUIRED exactly as the environment has it. */
export async function runEmailVerification(
  db: Db,
  command: EmailVerificationCommand,
  setting: string | undefined
): Promise<EmailVerificationResult> {
  switch (command.kind) {
    case 'mark-guests':
      return { lines: [`Marked ${await emailVerification.markGuests(db)} guest account(s).`], exitCode: 0 };
    case 'status':
      try {
        const cleared = await emailVerification.countCleared(db);
        return {
          lines: [`Migration 0003 is applied: auth.email_verification_cleared is there and holds ${cleared} account(s).`],
          exitCode: 0,
        };
      } catch (err) {
        if (!(err instanceof Error) || redactError(err).code !== UNDEFINED_TABLE) throw err;
        return {
          lines: ['auth.email_verification_cleared is MISSING: migration 0003 is not applied here. Do not turn the rule on.'],
          exitCode: 1,
        };
      }
    case 'count-sessions': {
      const { accounts, sessions } = await emailVerification.countUnprovenSessions(db);
      return {
        lines: [`${accounts} unverified password-only account(s) have a live session (${sessions} session(s)). Nothing was ended.`],
        exitCode: 0,
      };
    }
    case 'end-sessions': {
      if (setting !== 'true') {
        return {
          lines: ['Refused: EMAIL_VERIFICATION_REQUIRED is not `true` here. Turn the rule on first. Nothing was ended.'],
          exitCode: 1,
        };
      }
      const { accounts, sessions } = await emailVerification.endUnprovenSessions(db, command.limit);
      return { lines: [`Ended ${sessions} session(s) of ${accounts} unverified password-only account(s).`], exitCode: 0 };
    }
  }
}

async function main(): Promise<void> {
  const command = parseArgs(process.argv.slice(2));
  if (!command) {
    console.error(USAGE);
    process.exit(1);
  }
  const { lines, exitCode } = await runEmailVerification(createDb(), command, process.env.EMAIL_VERIFICATION_REQUIRED);
  for (const line of lines) (exitCode === 0 ? console.log : console.error)(line);
  process.exit(exitCode);
}

if (process.argv[1]?.endsWith('email-verification.ts')) {
  main().catch((err: unknown) => {
    // By name and code only: a driver error's message can carry an address.
    console.error('email-verification failed:', err instanceof Error ? redactError(err) : { name: 'unknown' });
    process.exit(1);
  });
}
