// The one-time code as a person meets it (#483): read from the mail, typed at
// the verify route. And a record of every session row ever written, since a row
// that is deleted again leaves no trace in the table.
import type { PGlite } from '@electric-sql/pglite';

import { codeMinuteKey } from '../../src/limits/code-limiter';
import { VERIFY_EMAIL_ROUTE } from '../../src/routes/verify-email';
import { send, type RequestOptions, type Service } from './service';

/** The codes mailed to `email`, oldest first. */
export function codesMailedTo(service: Service, email: string): string[] {
  return service.mail.flatMap((message) => {
    const code = message.to === email ? />(\d{6})<\/p>/.exec(message.html)?.[1] : undefined;
    return code ? [code] : [];
  });
}

/** The newest code mailed to `email`. */
export function codeMailedTo(service: Service, email: string): string {
  const code = codesMailedTo(service, email).at(-1);
  if (!code) throw new Error('no code was mailed to this address');
  return code;
}

/** As if the minute since this address's last code had passed: the next request for one is not held back. */
export async function allowNextCode(service: Service, email: string): Promise<void> {
  await service.client.query('delete from auth.rate_limit where key = $1', [codeMinuteKey(email)]);
}

/** Six digits that are not `code`. */
export const wrongFor = (code: string): string => (code === '111111' ? '222222' : '111111');

export function verify(service: Service, email: string, otp: string, opts: Omit<RequestOptions, 'body'> = {}) {
  return send(service.publicUrl, VERIFY_EMAIL_ROUTE, { ...opts, body: { email, otp } });
}

/** An answer as `[status, code]`; the code is null on a success. */
export async function outcome(response: Response | Promise<Response>): Promise<[number, string | null]> {
  const res = await response;
  const text = await res.text();
  return [res.status, text ? ((JSON.parse(text) as { code?: string }).code ?? null) : null];
}

/** Records every insert into `auth.session` from now on; returns how many there were. */
export async function recordSessionInserts(client: PGlite): Promise<() => Promise<number>> {
  await client.exec(`
    create table public.session_inserts (at timestamptz not null default now());
    create function public.record_session_insert() returns trigger language plpgsql as
      $$ begin insert into public.session_inserts default values; return new; end $$;
    create trigger record_session_insert after insert on auth.session
      for each row execute function public.record_session_insert();
  `);
  return async () => {
    const { rows } = await client.query<{ n: number }>('select count(*)::int as n from public.session_inserts');
    return rows[0]?.n ?? 0;
  };
}

/** The account's row, every column. */
export async function accountRow(service: Service, email: string): Promise<Record<string, unknown> | undefined> {
  const { rows } = await service.client.query<Record<string, unknown>>('select * from auth.users where email = $1', [email]);
  return rows[0];
}

/** The live code's stored value, or undefined when there is none. */
export async function storedCode(service: Service, email: string): Promise<string | undefined> {
  const { rows } = await service.client.query<{ value: string }>(
    'select value from auth.verification where identifier = $1',
    [`email-verification-otp-${email}`]
  );
  if (rows.length > 1) throw new Error('more than one code is stored for this address');
  return rows[0]?.value;
}

/** A session of the account, written straight to the table; returns its token. */
export async function insertSession(service: Service, email: string): Promise<string> {
  const token = Array.from({ length: 32 }, () => Math.floor(Math.random() * 36).toString(36)).join('');
  await service.client.query(
    `insert into auth.session (token, expires_at, updated_at, user_id)
     select $1, now() + interval '30 days', now(), id from auth.users where email = $2`,
    [token, email]
  );
  return token;
}
