/**
 * `created_at` values for the messages one request stores (#303). The column's
 * default, `now()`, is the transaction's start time, so rows inserted in one
 * transaction would tie and read back in random order. Each call returns a time
 * strictly later than the last, and never earlier than this server's clock.
 */
export function messageClock(): () => Date {
  let last = -Infinity;
  return () => {
    last = Math.max(Date.now(), last + 1);
    return new Date(last);
  };
}
