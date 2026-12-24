/**
 * The shapes a value must have to leave the app in an error report (#468).
 *
 * Everything here answers one question about one value, and answers `undefined`
 * when it is not on the shape. Nothing is repaired or shortened: a value that
 * does not fit is left out. Every read of an error goes through `read`, since
 * a getter on a thrown object may itself throw.
 */

/** `object[key]`, or undefined when there is no object or the read throws. */
export function read(object: unknown, key: string): unknown {
  if ((typeof object !== 'object' && typeof object !== 'function') || object === null) return undefined;
  try {
    return (object as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
}

/** The value when it is a string on the shape. */
export function matching(value: unknown, shape: RegExp): string | undefined {
  return typeof value === 'string' && shape.test(value) ? value : undefined;
}

/** Type names that do not end in `Error` or `Exception`. */
const KNOWN_NAMES = new Set(['UnhandledRejection', 'ErrorEvent', 'C++ Exception']);
const NAME = /^(?=.{1,64}$)[A-Za-z][A-Za-z0-9]*(?:Error|Exception)$|^(?:Error|Exception)$/;
/** A POSIX signal or a Mach exception: a native crash. */
const CRASH_NAME = /^(?:SIG[A-Z]{2,8}|EXC_[A-Z_]{2,32})$/;

/** An error's type name, or `Error` when it does not look like one. */
export function safeName(value: unknown): string {
  if (typeof value !== 'string') return 'Error';
  return KNOWN_NAMES.has(value) || NAME.test(value) || CRASH_NAME.test(value) ? value : 'Error';
}

/**
 * An error code: a constant such as `INVALID_TOKEN`, or an HTTP status.
 * Narrow on purpose. This app has a `code` that holds Apple's authorization
 * code (`lib/auth/apple-code.ts`), and a wider shape would also let a UUID
 * (a share, thread or user id) through.
 */
export function safeCode(value: unknown): string | undefined {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value >= 100 && value <= 599 ? String(value) : undefined;
  }
  return matching(value, /^[A-Z][A-Z0-9_]{1,39}$/);
}

/**
 * What may stand for an error's message: its code, its HTTP status, or the
 * number of a minified React error. That error's own text goes on with
 * arguments, which can be text from the page, so only the number is taken.
 */
export function safeValue(error: unknown): string | undefined {
  const code = safeCode(read(error, 'code')) ?? safeCode(read(error, 'status'));
  if (code) return code;
  const message = read(error, 'message');
  const react = typeof message === 'string' ? /^Minified React error #(\d{1,4});/.exec(message) : null;
  return react ? `React #${react[1]}` : undefined;
}

/** The first line of a stack in Safari and Firefox, which leave the message out: `run@https://…`. */
const STARTS_WITH_FRAME = /^[^\s@]*@(?:[a-z][a-z-]*:\/\/|\[native code\]|\n|$)/;

/**
 * The frames of an error's stack, without its message. Chrome and Hermes put
 * the message first, over as many lines as it has, and a line of it can look
 * like a frame (`at What is zakat (x:1:2)`); a stack parser would then report
 * that text as a function. A stack whose start is not understood, for one
 * because the message was changed later, gives no frames.
 */
export function framesOf(error: unknown): string {
  const stack = read(error, 'stack');
  if (typeof stack !== 'string') return '';
  if (STARTS_WITH_FRAME.test(stack)) return stack;
  const message = read(error, 'message');
  const firstLine = stack.split('\n', 1)[0];
  if (typeof message !== 'string' || message === '') {
    return /^[\w$.]*:? ?$/.test(firstLine) ? stack.slice(firstLine.length) : '';
  }
  // `TypeError: ` or a class's name may stand before the message, on its line.
  const at = stack.indexOf(message);
  return at >= 0 && at <= firstLine.length ? stack.slice(at + message.length) : '';
}

/** The error that was thrown, then its causes, at most `limit` of them. */
export function causes(error: unknown, limit: number): unknown[] {
  const errors: unknown[] = [];
  for (let next = error; next !== undefined && next !== null && errors.length < limit; next = read(next, 'cause')) {
    if (errors.includes(next)) break;
    errors.push(next);
  }
  return errors;
}
