-- What migration 0003_email_verification will do to the accounts of the AUTH
-- database (#483). READ-ONLY. Run it before the migration and again after it:
--
--   psql "$AUTH_DATABASE_URL" -X -q -v ON_ERROR_STOP=1 -f apps/auth/scripts/email-verification/counts.sql
--
-- It prints four `key|value` lines:
--   to_clear              accounts that lose the verified mark; 0 afterwards
--   to_clear_no_password  how many of those have no password. Expected: 0. If
--                         it is not, stop and decide before applying anything
--   guests_to_mark        guest accounts that get the mark; afterwards 0, or the
--                         few made since (the old service does not mark them)
--   left_alone            accounts with a password and a Google or Apple
--                         identity; the migration does not touch them
--
-- The conditions are the migration's own, and the guest one is
-- packages/types/src/guest-address.ts's. Tests run all three over one table.
\set ON_ERROR_STOP on
\pset format unaligned
\pset tuples_only on
BEGIN TRANSACTION READ ONLY;
WITH facts AS (
  SELECT
    u.email_verified AS verified,
    translate(u.email, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz') ~ '^guest_[a-z0-9]{10}@(ansari[.]chat|askansari[.]ai)$' AS guest,
    EXISTS (SELECT 1 FROM auth.account a WHERE a.user_id = u.id AND a.provider_id IN ('google', 'apple')) AS provider,
    EXISTS (SELECT 1 FROM auth.account a WHERE a.user_id = u.id AND a.provider_id = 'credential' AND a.password IS NOT NULL) AS has_password
  FROM auth.users u
)
SELECT line.key, line.value
FROM (
  SELECT
    count(*) FILTER (WHERE verified AND NOT provider AND NOT guest) AS to_clear,
    count(*) FILTER (WHERE verified AND NOT provider AND NOT guest AND NOT has_password) AS to_clear_no_password,
    count(*) FILTER (WHERE guest AND NOT verified) AS guests_to_mark,
    count(*) FILTER (WHERE has_password AND provider) AS left_alone
  FROM facts
) n
CROSS JOIN LATERAL (VALUES
  (1, 'to_clear', n.to_clear),
  (2, 'to_clear_no_password', n.to_clear_no_password),
  (3, 'guests_to_mark', n.guests_to_mark),
  (4, 'left_alone', n.left_alone)
) AS line(ord, key, value)
ORDER BY line.ord;
COMMIT;
