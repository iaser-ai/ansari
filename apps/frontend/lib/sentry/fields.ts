import names from './names.json';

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

/**
 * Every name an error may be reported under. A fixed list, not a shape: any
 * library can assign `error.name` from data, and a short id, a host or a token
 * fits every shape that a class name fits. A class of our own goes to
 * names.json when it is made (`fields.test.ts` finds the ones that assign
 * `name = '…'`).
 */
const NAMES: ReadonlySet<string> = new Set(names.flatMap((group) => group.names));

/** An error's name when it is on the list, or `Error`. */
export function safeName(value: unknown): string {
  return typeof value === 'string' && NAMES.has(value) ? value : 'Error';
}

/** Whether `safeName` leaves out a name that was there. */
export function losesName(value: unknown): boolean {
  return typeof value === 'string' && value !== '' && !NAMES.has(value);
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
 * What is reported of what an error says: its code, its HTTP status, or the
 * number of a minified React error. That error's own text goes on with
 * arguments, which can be text from the page, so only the number is taken.
 */
export function codeOf(error: unknown): string | undefined {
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
 * because the message was changed later, gives no frames. One change cannot be
 * seen: a message cut at the end of a line, whose next line looks like a frame.
 */
export function framesOf(error: unknown): string {
  const stack = read(error, 'stack');
  if (typeof stack !== 'string') return '';
  const message = read(error, 'message');
  // An error without a name has its message at the very start in Chrome and
  // Hermes, and a message can begin like a frame. Their own frames are lines
  // of `    at …`, which Safari and Firefox never write.
  const startsWithMessage = typeof message === 'string' && message !== '' && `${stack}\n`.startsWith(`${message}\n`);
  if (STARTS_WITH_FRAME.test(stack) && !startsWithMessage && !/\n\s+at /.test(stack)) return stack;
  const firstLine = stack.split('\n', 1)[0];
  if (typeof message !== 'string' || message === '') {
    return /^[\w$.]*:? ?$/.test(firstLine) ? stack.slice(firstLine.length) : '';
  }
  // `TypeError: ` or a class's name may stand before the message, on its line.
  // The message ends its own last line; if not, it is only a part of the first.
  for (let at = stack.indexOf(message); at >= 0 && at <= firstLine.length; at = stack.indexOf(message, at + 1)) {
    const rest = stack.slice(at + message.length);
    if (rest === '' || rest.startsWith('\n')) return rest;
  }
  return '';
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
