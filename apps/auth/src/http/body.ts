// Reading a request body in apps/auth's own routes (#466). apps/auth runs no
// body parser before its routers, so a route that needs the body reads it here:
// bounded, and with one media-type rule for every route that takes JSON.
import type { Request, Response } from 'express';

/**
 * The JSON media type every apps/auth route that reads a body admits:
 * `application/json`, any case, with no parameter or with `charset=utf-8`
 * only (React Native's Android networking may append it). One rule, so a
 * client or a proxy that adds the charset is never admitted by one route and
 * refused by the next.
 */
export const JSON_MEDIA_TYPE = /^application\/json\s*(?:;\s*charset\s*=\s*"?utf-8"?\s*)?$/i;

export function isJsonMediaType(value: unknown): boolean {
  return typeof value === 'string' && JSON_MEDIA_TYPE.test(value.trim());
}

/**
 * The body as JSON, read at most `limit` bytes; undefined
 * when it is larger (a declared length over the bound is refused before any
 * read; a stream is cut the moment it passes it, never drained), not JSON, or
 * the read fails. On success `req.body` holds it and the stream has ended, so
 * better-call's adapter re-serializes it for Better Auth (better-call 1.4.6
 * dist/adapters/node/request.mjs:38-40, :108-117). Express's own parser is not
 * used: past its limit it drains the rest of the request before it answers,
 * so a body that never ends would never be answered.
 */
export function boundedBody(req: Request, limit: number): Promise<unknown> {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > limit) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    const finish = (value: unknown) => {
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('error', onFail);
      req.off('aborted', onFail);
      resolve(value);
    };
    const onData = (chunk: Buffer) => {
      total += chunk.length;
      if (total > limit) {
        req.pause();
        finish(undefined);
        return;
      }
      chunks.push(chunk);
    };
    const onEnd = () => {
      try {
        const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        req.body = parsed;
        finish(parsed);
      } catch {
        finish(undefined);
      }
    };
    const onFail = () => finish(undefined);
    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onFail);
    req.on('aborted', onFail);
  });
}

/**
 * After refusing a body that was not read to its end (too large, or still
 * streaming): close the connection once the answer is out, so the rest is
 * never read and the socket does not linger.
 */
export function closeAfterUnreadBody(req: Request, res: Response): void {
  if (req.readableEnded) return;
  res.set('Connection', 'close');
  res.on('finish', () => req.destroy());
}

/** What an answered request may still send before its connection is closed. */
export const UNREAD_DRAIN_LIMIT = 64 * 1024;
/** How long an answered request has to finish sending before its connection is closed. */
export const UNREAD_DRAIN_MS = 1_000;

/**
 * For a route that may answer before reading the body (a refused token, a
 * budget, a refused media type): once the answer is out, the rest of the body
 * is drained, so a short one ends and the connection stays usable for the
 * client's next request. A body that is still coming past UNREAD_DRAIN_LIMIT,
 * or after UNREAD_DRAIN_MS, is ended by destroying the connection: an endless
 * upload is never held open. Registered first, it covers every answer.
 */
export function destroyUnreadOnFinish(req: Request, res: Response): void {
  res.on('finish', () => {
    if (req.readableEnded || req.destroyed) return;
    let seen = 0;
    const cut = () => {
      clearTimeout(timer);
      req.destroy();
    };
    const timer = setTimeout(cut, UNREAD_DRAIN_MS);
    timer.unref();
    req.on('data', (chunk: Buffer) => {
      seen += chunk.length;
      if (seen > UNREAD_DRAIN_LIMIT) cut();
    });
    req.once('end', () => clearTimeout(timer));
    req.resume();
  });
}
