// What a service logs and sends to Sentry for a server error (#470, #479),
// shared by apps/auth and apps/api. Pure: no Sentry, no console, no clock of
// its own beyond `Date.now`; each service passes in how it sends, how it logs
// and how it reduces an error to `{name, code}`.
//
// The event never carries the error itself: a driver error's message
// (drizzle's "Failed query: … params: …") can quote an email, a token or a
// hash. It carries a fresh Error with the original's name and code, and the
// original's stack frames only (lines that are a call site, never its
// message).

/**
 * The floor's window on server-error events, in seconds, per place a failure
 * is answered: the first in a window is sent at once, the rest are counted and
 * their number rides on the next window's first event. One minute: a new fault
 * still shows within seconds, and an outage, in which every request and every
 * health probe is a 5xx, costs one event per place per minute instead of one
 * per request.
 */
export const SERVER_ERROR_EVENT_WINDOW_SECONDS = 60;

/** Count one event in `name`'s fixed window; true the first time the count reaches `threshold`. */
export type FixedWindowTally = (name: string, threshold: number) => boolean;

/**
 * Fixed windows of `windowMs` per name, in process: a name's window starts at
 * its first event and ends `windowMs` later; the next event after that starts
 * a new one. Each window says true once, when its count reaches the threshold.
 */
export function createFixedWindowTally(windowMs: number, now: () => number = Date.now): FixedWindowTally {
  const windows = new Map<string, { start: number; count: number; fired: boolean }>();
  return (name, threshold) => {
    const at = now();
    let window = windows.get(name);
    if (!window || at - window.start >= windowMs) {
      window = { start: at, count: 0, fired: false };
      windows.set(name, window);
    }
    window.count += 1;
    if (window.fired || window.count < threshold) return false;
    window.fired = true;
    return true;
  };
}

/** An error reduced to what may be logged and sent: `{name, code}` only. */
export type ErrorMeta = (err: unknown) => { name: string; code?: unknown };

/** One V8 call-site line (`    at fn (file:1:2)`). */
const STACK_FRAME = /^ {4}at .*:\d+:\d+\)?$/;

/**
 * The call sites of `err`'s stack, read only after its header (`String(err)`,
 * the name and the whole message, which may span lines and may itself look
 * like a call site). A stack that does not start with that header (a message
 * changed after construction) gives no frames at all. Never throws: an error
 * whose `stack` or `toString` throws when read gives no frames either.
 */
export function callSites(err: unknown): string[] {
  try {
    if (!(err instanceof Error)) return [];
    const stack: unknown = err.stack;
    if (typeof stack !== 'string') return [];
    const header = String(err);
    if (!stack.startsWith(`${header}\n`)) return [];
    return stack.slice(header.length + 1).split('\n').filter((line) => STACK_FRAME.test(line));
  } catch {
    return [];
  }
}

/**
 * What Sentry receives for `err`: its name, `where` and its code as the
 * message, and its call sites. No cause: Sentry would send a cause whole.
 */
export function scrubbedError(where: string, err: unknown, errorMeta: ErrorMeta): Error {
  const { name, code } = errorMeta(err);
  const scrubbed = new Error(code === undefined ? where : `${where} (code ${String(code)})`);
  scrubbed.name = name;
  scrubbed.stack = [`${scrubbed.name}: ${scrubbed.message}`, ...callSites(err)].join('\n');
  return scrubbed;
}

/**
 * The one call for a failure answered at `where`: always one log line,
 * `<logAs> {name, code}` (`<where> failed:` by default), and an event when the
 * floor lets it through.
 */
export type ReportServerError = (where: string, err: unknown, logAs?: string) => void;

/** What one floored event carries: the scrubbed error and how many failures at `where` were held back before it. */
export type ServerErrorEvent = { where: string; error: Error; suppressed: number };

export type ServerErrorFloorOptions = {
  /** The window, in ms; SERVER_ERROR_EVENT_WINDOW_SECONDS by default. */
  windowMs?: number;
  now?: () => number;
  /** Sends one event (to Sentry). */
  send: (event: ServerErrorEvent) => void;
  /** Writes the log line of every failure, sent or held back. */
  log: (logAs: string, meta: ReturnType<ErrorMeta>) => void;
  errorMeta: ErrorMeta;
};

/**
 * The floor: per `where`, a fixed window that opens at its first failure,
 * which is sent; the rest in the window are counted, never sent. The count
 * since the last event rides on the next one. In process, so a restart sends
 * at once, which errs loud.
 */
export function createServerErrorFloor({
  windowMs = SERVER_ERROR_EVENT_WINDOW_SECONDS * 1000,
  now = Date.now,
  send,
  log,
  errorMeta,
}: ServerErrorFloorOptions): ReportServerError {
  const tally = createFixedWindowTally(windowMs, now);
  const suppressed = new Map<string, number>();
  return (where, err, logAs = `${where} failed:`) => {
    log(logAs, errorMeta(err));
    if (!tally(where, 1)) {
      suppressed.set(where, (suppressed.get(where) ?? 0) + 1);
      return;
    }
    send({ where, error: scrubbedError(where, err, errorMeta), suppressed: suppressed.get(where) ?? 0 });
    suppressed.delete(where);
  };
}
