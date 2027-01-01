// The one place apps/api writes to `console` and sends to Sentry from (#479).
//
//   report            a failure, at the place it was answered or caught: always
//                     one log line, and one Sentry event when the floor lets it
//                     through (the first at a place in a window; the rest are
//                     counted and their number rides on the next event).
//   reportCondition   the same for a named condition with no error value.
//   logLine           a log line: a fixed text and, optionally, fields.
//   diagnostic        a Sentry message event for a condition that is not a
//                     failure: a fixed message, a level, fields.
//
// An error is logged and sent as its type name, its code and its call sites,
// never its message, its cause or its own properties: any of those can carry
// user content. An `Error` among a line's fields, at any depth, is reduced to
// `{name, code}` here, so no caller has to.
//
// Every line goes through the live `console` at each call, never a reference
// taken at load: apps/eval replaces `console.warn` and `console.error` at run
// time to count lines.
//
// This file imports nothing from `next`: the engine reaches it, and apps/eval
// typechecks and runs the engine.
import {
  SERVER_ERROR_EVENT_WINDOW_SECONDS,
  createServerErrorFloor,
  scrubbedError,
  type ServerErrorEvent,
} from '@ansari/server-errors';
import * as Sentry from '@sentry/nextjs';

import { safeErrorMeta } from '../log';
import type { Place } from './places';

/** What is logged and sent for an error: its type name and, when it has one, its code. */
export type ErrorShape = { name: string; code?: string };

/** An identifier of at most 64 characters. */
const NAME_TOKEN = /^[A-Za-z_$][A-Za-z0-9_$]{0,63}$/;
/** At most 64 characters from letters, digits and `_ . : -`. */
const CODE_TOKEN = /^[A-Za-z0-9_.:-]{1,64}$/;

/** A named condition reported where there is no error value. */
class Condition {
  constructor(
    readonly name: string,
    readonly code: string | undefined
  ) {}
}

function metaOf(err: unknown): { name: unknown; code?: unknown } {
  if (err instanceof Condition) return { name: err.name, code: err.code };
  try {
    return safeErrorMeta(err);
  } catch {
    return { name: 'Error' };
  }
}

/**
 * `safeErrorMeta`'s name and code, each passed only if it has the form of a
 * token: otherwise the name is `Error` and there is no code. A name or code is
 * therefore short and cannot hold a space, a quote or an address.
 */
export function errorShape(err: unknown): ErrorShape {
  const meta = metaOf(err);
  const name = typeof meta.name === 'string' && NAME_TOKEN.test(meta.name) ? meta.name : 'Error';
  return typeof meta.code === 'string' && CODE_TOKEN.test(meta.code) ? { name, code: meta.code } : { name };
}

/** What a caller may pass as a field. A string's content is the caller's to keep free of user content. */
export type LogValue = string | number | boolean | null | undefined | Error | readonly LogValue[] | { readonly [key: string]: LogValue };

/** What is written for it: the same, with every `Error` replaced by its shape. */
export type LoggedValue = string | number | boolean | null | undefined | ErrorShape | LoggedValue[] | { [key: string]: LoggedValue };

const MAX_DEPTH = 8;
/** Written for a value a field may not hold (a function, a class instance, a cycle, a value nested too deep). */
const UNSUPPORTED = '[unsupported]';

function isPlainObject(value: object): boolean {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function reduce(value: unknown, depth: number, seen: Set<object>): LoggedValue {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value !== 'object') return UNSUPPORTED;
  if (value instanceof Error) return errorShape(value);
  if (depth >= MAX_DEPTH || seen.has(value)) return UNSUPPORTED;
  if (!Array.isArray(value) && !isPlainObject(value)) return UNSUPPORTED;
  seen.add(value);
  try {
    if (Array.isArray(value)) return value.map((item) => reduce(item, depth + 1, seen));
    const out: { [key: string]: LoggedValue } = {};
    for (const [key, item] of Object.entries(value)) out[key] = reduce(item, depth + 1, seen);
    return out;
  } finally {
    seen.delete(value);
  }
}

/** `value` with every `Error` in it, at any depth, replaced by its shape. Never throws. */
export function loggedValue(value: LogValue): LoggedValue {
  try {
    return reduce(value, 0, new Set());
  } catch {
    return UNSUPPORTED;
  }
}

// The mark: every error reported, and every scrubbed error built here, by
// object identity and held weakly. Reporting a marked error does nothing, so an
// error reported where it was caught and then rethrown is not reported again;
// the backstop (backstop.ts) recognises a module-built exception by the same mark.
//
// A production build holds this module three times (#617): in the route
// handlers' chunks, in middleware.js and in instrumentation.js, which has the
// backstop and onRequestError. So the sets belong to the process, not to the
// module: the first copy to load makes them and the others find them. Nothing
// is written on the error, so no error can carry the mark or copy it. Only this
// file may name the key (tests/sentry/built-server.test.ts).
type Marks = { readonly reported: WeakSet<object>; readonly built: WeakSet<object> };
const MARKS = Symbol.for('ansari-api/report/marks');

/** Whether `value` really is a WeakSet: the call throws on anything else, whatever its prototype. */
function isWeakSet(value: unknown): value is WeakSet<object> {
  try {
    WeakSet.prototype.has.call(value as WeakSet<object>, {});
    return true;
  } catch {
    return false;
  }
}

/** The process's sets, made if the key is free; undefined if it holds anything but two WeakSets. Never throws. */
function processMarks(): Marks | undefined {
  try {
    const host = globalThis as { [MARKS]?: Marks };
    if (!(MARKS in host)) {
      // Not writable or configurable, so it cannot be replaced; not enumerable, so no copy of the global's properties takes it along.
      Object.defineProperty(host, MARKS, {
        value: Object.freeze({ reported: new WeakSet<object>(), built: new WeakSet<object>() }),
      });
    }
    const { reported, built } = host[MARKS]!;
    return isWeakSet(reported) && isWeakSet(built) ? { reported, built } : undefined;
  } catch {
    return undefined;
  }
}

// Without the sets it fails closed: no error counts as built or as reported, so
// the backstop removes every exception's message. Said once, as each copy loads.
const marks = processMarks();
if (!marks) logLine('error', 'report marks unusable: exceptions are sent without their place and code');

const isObject = (value: unknown): value is object => (typeof value === 'object' && value !== null) || typeof value === 'function';

/** True for an error already reported, and for a scrubbed error this module built. */
export function isReported(err: unknown): boolean {
  return isObject(err) && marks !== undefined && (marks.reported.has(err) || marks.built.has(err));
}

/** True for an exception this module built: its message is the place and code, never an error's own text. */
export function isBuiltHere(err: unknown): boolean {
  return isObject(err) && marks !== undefined && marks.built.has(err);
}

/**
 * The scrubbed form of `err` for `place`, marked: a fresh Error named for the
 * original, whose message is the place and code and whose stack is the
 * original's call sites only. No cause.
 */
export function scrubbed(place: Place, err: unknown): Error {
  const error = scrubbedError(place, err, errorShape);
  marks?.built.add(error);
  return error;
}

export type LogLevel = 'error' | 'warn' | 'info' | 'log';

function write(level: LogLevel, text: string, ...rest: LoggedValue[]): void {
  // The live console, read at each call.
  console[level](text, ...rest);
}

/** One line: `text`, then `fields` with every `Error` in it reduced to its shape. Never throws. */
export function logLine(level: LogLevel, text: string, fields?: LogValue): void {
  try {
    if (fields === undefined) write(level, text);
    else write(level, text, loggedValue(fields));
  } catch {
    // A log line that cannot be written must not fail the request.
  }
}

export type DiagnosticLevel = 'error' | 'warning' | 'info';

/**
 * A Sentry message event for a condition that is not a failure. `message` is
 * fixed text, or fixed text with a word from a closed vocabulary; `fields` are
 * its extras, under the same rule as a log line's; `tags` are short fixed
 * words. Not floored. Never throws.
 */
export function diagnostic(
  message: string,
  level: DiagnosticLevel,
  fields?: { readonly [key: string]: LogValue },
  tags?: { readonly [key: string]: string | number | boolean }
): void {
  try {
    const extra = fields === undefined ? undefined : (loggedValue(fields) as Record<string, unknown>);
    Sentry.captureMessage(message, { level, ...(extra && { extra }), ...(tags && { tags: { ...tags } }) });
  } catch (failure) {
    sendFailed({ message, ...errorShape(failure) });
  }
}

function sendFailed(fields: { [key: string]: LoggedValue }): void {
  try {
    write('error', 'report send failed:', fields);
  } catch {
    // Nothing left to try.
  }
}

/** One Sentry event, tagged `server-error: <place>`, with `suppressed` as its one extra. */
export function sendServerErrorEvent({ where, error, suppressed }: ServerErrorEvent): void {
  Sentry.captureException(error, { level: 'error', tags: { 'server-error': where }, extra: { suppressed } });
}

export type ReportOptions = {
  /** The line's fixed text; `<place> failed:` by default. */
  logAs?: string;
  /** Fields written after the error's shape on the log line. They are not sent. */
  fields?: { readonly [key: string]: LogValue };
};

export type Reporter = {
  /**
   * A failure answered or caught at `place`: one log line, and one event when
   * the floor lets it through. An error already reported is a no-op. Never throws.
   */
  report(place: Place, err: unknown, options?: ReportOptions): void;
  /** The same for a named condition with no error value; the event has no frames. */
  reportCondition(place: Place, name: string, code?: string | number, options?: ReportOptions): void;
};

export type ReporterOptions = {
  /** The floor's window, in ms; SERVER_ERROR_EVENT_WINDOW_SECONDS by default. */
  windowMs?: number;
  now?: () => number;
  send?: (event: ServerErrorEvent) => void;
};

/** A reporter with a floor of its own. The service uses one (below); tests build theirs with a clock and a send. */
export function createReporter({
  windowMs = SERVER_ERROR_EVENT_WINDOW_SECONDS * 1000,
  // Read at each call, so a test that replaces `Date` moves this clock too.
  now = () => Date.now(),
  send = sendServerErrorEvent,
}: ReporterOptions = {}): Reporter {
  const floor = createServerErrorFloor({
    windowMs,
    now,
    send: (event) => {
      marks?.built.add(event.error);
      try {
        send(event);
      } catch (failure) {
        // The failure is counted as sent: the floor bounds this line to one per event attempted.
        sendFailed({ place: event.where, ...errorShape(failure) });
      }
    },
    // The line is written by `line` below, with the caller's fields.
    log: () => undefined,
    errorMeta: errorShape,
  });

  function line(place: Place, err: unknown, options: ReportOptions | undefined): void {
    const text = options?.logAs ?? `${place} failed:`;
    try {
      if (options?.fields === undefined) write('error', text, errorShape(err));
      else write('error', text, errorShape(err), loggedValue(options.fields));
    } catch {
      // A log line that cannot be written must not stop the event or the request.
    }
  }

  function report(place: Place, err: unknown, options?: ReportOptions): void {
    try {
      if (isReported(err)) return;
      if (isObject(err)) marks?.reported.add(err);
      line(place, err, options);
      floor(place, err);
    } catch (failure) {
      sendFailed({ place, ...errorShape(failure) });
    }
  }

  return {
    report,
    reportCondition: (place, name, code, options) =>
      report(place, new Condition(name, code === undefined ? undefined : String(code)), options),
  };
}

/** The service's reporter: one floor per process and per bundle that holds this module. */
let reporter = createReporter();

/** Starts the service's floor again, with every window closed. For tests: a test that counts events needs a window of its own. */
export function resetReportFloor(): void {
  reporter = createReporter();
}

export const report: Reporter['report'] = (place, err, options) => reporter.report(place, err, options);
export const reportCondition: Reporter['reportCondition'] = (place, name, code, options) =>
  reporter.reportCondition(place, name, code, options);
