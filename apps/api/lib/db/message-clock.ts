/**
 * `created_at` values for the messages one request stores (#303). The column's
 * default, `now()`, is the transaction's start time, so rows inserted in one
 * transaction would tie and read back in random order. Each call returns a time
 * strictly later than the last, and never earlier than this server's clock.
 *
 * Precondition: every message of the thread is stamped by this one clock. Both
 * keyed routes create a fresh thread per request, so this holds there. A route
 * that APPENDS to an existing thread must not mix these times with rows the
 * database stamped: the two clocks can disagree, and the order with them.
 */
export function messageClock(): () => Date {
  let last = -Infinity;
  return () => {
    last = Math.max(Date.now(), last + 1);
    return new Date(last);
  };
}
