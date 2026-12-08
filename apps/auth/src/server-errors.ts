// Unexpected 5xx answers, reported to Sentry (#470). Every 5xx is logged
// `{name, code}`; its Sentry event is floored per place it is answered
// (`where`): the first in a SERVER_ERROR_EVENT_WINDOW is sent at once, the rest
// in that window are counted, and the next window's first event carries how
// many were held back (`suppressed`, a number). The event never carries the error itself: a driver error's
// message (drizzle's "Failed query: … params: …") can quote an email, a token
// or a hash. It carries a fresh Error with the original's name and code, and
// the original's stack frames only (lines that are a call site, never its
// message). The request on the event is scrubbed by `scrubRequestEvent`
// (alerts.ts, #333), as on every other event.
//
// createApp builds one reporter and hands it to every place below.
//
//   authHandler       Better Auth's router. createAuth() sets
//                     `onAPIError: { throw: true }`, so every error that is
//                     not an APIError, whether raised in the router's
//                     onRequest (its rate limiter's storage) or inside an
//                     endpoint, leaves auth.handler and is answered here with
//                     the empty 500 better-call sends.
//   the reporter      a route that answers its own 5xx (account, the key
//                     verify route, the WhatsApp exchange, /health).
//   unhandledError    the last Express middleware: anything else.
import { limits, redactError } from '@ansari/auth';
import * as Sentry from '@sentry/node';
import type { NextFunction, Request, Response } from 'express';

import { createFixedWindowTally } from './alerts';

/** `{name, code}` only: a driver error's message can carry query parameters. */
export function errorMeta(err: unknown): { name: string; code?: unknown } {
  return err instanceof Error ? redactError(err) : { name: 'unknown' };
}

/** One V8 call-site line (`    at fn (file:1:2)`). */
const STACK_FRAME = /^ {4}at .*:\d+:\d+\)?$/;

/**
 * The call sites of `err`'s stack, read only after its header (`String(err)`,
 * the name and the whole message, which may span lines and may itself look
 * like a call site). A stack that does not start with that header (a message
 * changed after construction) gives no frames at all.
 */
function callSites(err: unknown): string[] {
  if (!(err instanceof Error) || typeof err.stack !== 'string') return [];
  const header = String(err);
  if (!err.stack.startsWith(`${header}\n`)) return [];
  return err.stack.slice(header.length + 1).split('\n').filter((line) => STACK_FRAME.test(line));
}

/**
 * What Sentry receives for `err`: its name, `where` and its code as the
 * message, and its call sites. No cause: Sentry would send a cause whole.
 */
export function scrubbedError(where: string, err: unknown): Error {
  const { name, code } = errorMeta(err);
  const scrubbed = new Error(code === undefined ? where : `${where} (code ${String(code)})`);
  scrubbed.name = name;
  scrubbed.stack = [`${scrubbed.name}: ${scrubbed.message}`, ...callSites(err)].join('\n');
  return scrubbed;
}

/**
 * The one call for a 5xx answered at `where`: always one log line,
 * `<logAs> {name, code}` (`<where> failed:` by default), and a Sentry event
 * when the floor lets it through.
 */
export type ReportServerError = (where: string, err: unknown, logAs?: string) => void;

/** What one floored event carries: the scrubbed error and how many 5xx at `where` were held back before it. */
export type ServerErrorEvent = { where: string; error: Error; suppressed: number };

/** One Sentry event, tagged `server-error: <where>`, with `suppressed` as its one extra. */
export function sendServerErrorEvent({ where, error, suppressed }: ServerErrorEvent): void {
  Sentry.captureException(error, { level: 'error', tags: { 'server-error': where }, extra: { suppressed } });
}

export type ServerErrorReporterOptions = {
  /** The window, in ms; SERVER_ERROR_EVENT_WINDOW by default. */
  windowMs?: number;
  now?: () => number;
  send?: (event: ServerErrorEvent) => void;
};

/**
 * The floor (house pattern, alerts.ts): per `where`, a fixed window that opens
 * at its first 5xx, which is sent; the rest in the window are counted, never
 * sent. The count since the last event rides on the next one. In process, so a
 * restart sends at once, which errs loud.
 */
export function createServerErrorReporter({
  windowMs = limits.SERVER_ERROR_EVENT_WINDOW * 1000,
  now = Date.now,
  send = sendServerErrorEvent,
}: ServerErrorReporterOptions = {}): ReportServerError {
  const tally = createFixedWindowTally(windowMs, now);
  const suppressed = new Map<string, number>();
  return (where, err, logAs = `${where} failed:`) => {
    console.error(logAs, errorMeta(err));
    if (!tally(where, 1)) {
      suppressed.set(where, (suppressed.get(where) ?? 0) + 1);
      return;
    }
    send({ where, error: scrubbedError(where, err), suppressed: suppressed.get(where) ?? 0 });
    suppressed.delete(where);
  };
}

export const AUTH_ROUTER = 'auth-router';

type FetchHandler = (request: globalThis.Request) => Promise<globalThis.Response>;

/**
 * Better Auth's handler, for `toNodeHandler`. A throw goes to `report` (logged
 * `{name, code}` only, and floored to Sentry), and answered with better-call's own empty 500 (no
 * body, no headers), so no client sees a change. An answer Better Auth made
 * passes through untouched; one of 500 or more (an APIError with a 5xx
 * status) goes to `report` with its status as the code. Nothing has been written to
 * the socket when the handler settles (`toNodeHandler` writes the Response
 * after), so this can never send a second answer. Exported so one path can
 * wrap it (#466).
 */
export function authHandler(handle: FetchHandler, report: ReportServerError): FetchHandler {
  return async (request) => {
    let response: globalThis.Response;
    try {
      response = await handle(request);
    } catch (err) {
      report(AUTH_ROUTER, err);
      return new globalThis.Response(null, { status: 500, statusText: 'Internal Server Error' });
    }
    if (response.status >= 500) {
      report(AUTH_ROUTER, Object.assign(new Error(), { name: 'APIError', code: response.status }), `${AUTH_ROUTER} answered:`);
    }
    return response;
  };
}

/** The status an error carries for Express (body-parser's 4xx); 500 for any other. */
function statusOf(err: unknown): number {
  const status = typeof err === 'object' && err !== null ? (err as { status?: unknown }).status : undefined;
  return typeof status === 'number' && status >= 400 && status < 600 ? status : 500;
}

export const EXPRESS = 'express';

/**
 * The last middleware. A 4xx error goes on to Express's own handler as it is.
 * A 5xx goes to `report` and is handed on scrubbed, so
 * Express answers it exactly as before (in production its body is the status
 * text alone) but its own log line carries no message. When the answer has
 * already started, Express ends the socket; nothing here writes.
 */
export function unhandledError(report: ReportServerError) {
  return (err: unknown, _req: Request, _res: Response, next: NextFunction): void => {
    const status = statusOf(err);
    if (status < 500) return next(err);
    report(EXPRESS, err);
    next(Object.assign(scrubbedError(EXPRESS, err), { status }));
  };
}
