// Unexpected 5xx answers, reported to Sentry (#470): one event per 5xx this
// service answers. The event never carries the error itself: a driver error's
// message (drizzle's "Failed query: … params: …") can quote an email, a token
// or a hash. It carries a fresh Error with the original's name and code, and
// the original's stack frames only (lines that are a call site, never its
// message). The request on the event is scrubbed by `scrubRequestEvent`
// (alerts.ts, #333), as on every other event.
//
//   authHandler       Better Auth's router. createAuth() sets
//                     `onAPIError: { throw: true }`, so every error that is
//                     not an APIError, whether raised in the router's
//                     onRequest (its rate limiter's storage) or inside an
//                     endpoint, leaves auth.handler and is answered here with
//                     the empty 500 better-call sends.
//   reportServerError a route that answers its own 5xx (account, the key
//                     verify route, the WhatsApp exchange, /health).
//   unhandledError    the last Express middleware: anything else.
import { redactError } from '@ansari/auth';
import * as Sentry from '@sentry/node';
import type { NextFunction, Request, Response } from 'express';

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

/** One Sentry event for a 5xx answered at `where`, tagged `server-error: <where>`. */
export function reportServerError(where: string, err: unknown): void {
  Sentry.captureException(scrubbedError(where, err), { level: 'error', tags: { 'server-error': where } });
}

export const AUTH_ROUTER = 'auth-router';

type FetchHandler = (request: globalThis.Request) => Promise<globalThis.Response>;

/**
 * Better Auth's handler, for `toNodeHandler`. A throw is logged `{name, code}`
 * only, reported once, and answered with better-call's own empty 500 (no
 * body, no headers), so no client sees a change. An answer Better Auth made
 * passes through untouched; one of 500 or more (an APIError with a 5xx
 * status) is logged by status and reported once. Nothing has been written to
 * the socket when the handler settles (`toNodeHandler` writes the Response
 * after), so this can never send a second answer. Exported so one path can
 * wrap it (#466).
 */
export function authHandler(handle: FetchHandler): FetchHandler {
  return async (request) => {
    let response: globalThis.Response;
    try {
      response = await handle(request);
    } catch (err) {
      console.error(`${AUTH_ROUTER} failed:`, errorMeta(err));
      reportServerError(AUTH_ROUTER, err);
      return new globalThis.Response(null, { status: 500, statusText: 'Internal Server Error' });
    }
    if (response.status >= 500) {
      console.error(`${AUTH_ROUTER} answered ${response.status}`);
      reportServerError(AUTH_ROUTER, Object.assign(new Error(), { name: 'APIError', code: response.status }));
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
 * A 5xx is logged `{name, code}`, reported once, and handed on scrubbed, so
 * Express answers it exactly as before (in production its body is the status
 * text alone) but its own log line carries no message. When the answer has
 * already started, Express ends the socket; nothing here writes.
 */
export function unhandledError(err: unknown, _req: Request, _res: Response, next: NextFunction): void {
  const status = statusOf(err);
  if (status < 500) return next(err);
  console.error(`${EXPRESS} failed:`, errorMeta(err));
  reportServerError(EXPRESS, err);
  next(Object.assign(scrubbedError(EXPRESS, err), { status }));
}
