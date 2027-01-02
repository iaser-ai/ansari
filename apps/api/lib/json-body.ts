// A request body read as JSON (#648). A body that is not valid JSON is the
// caller's fault: 400, nothing reported as an error, and one log line with
// what is needed to find out why it arrived so.
//
// The line holds the place, two sizes and how they compare, a class from a fixed
// list, the position the parser stopped at, whether the first byte is `{` and the
// last `}`, whether a `Content-Encoding` was declared, and the kind of
// `Content-Type`. Every value is a number, a boolean or a fixed word. The
// parser's message quotes the body, so it is read here and goes nowhere else.
import type { NextResponse } from 'next/server';

import { createErrorResponse } from './error-response';
import { logLine } from './report';
import type { Place } from './report/places';

export const INVALID_JSON_DETAIL = 'The request body is not valid JSON.';

export type InvalidJsonClass =
  | 'empty'
  | 'unexpected-end'
  | 'bad-control-character'
  | 'bad-escape'
  | 'trailing-data'
  | 'bad-token'
  | 'other';

/**
 * Where the parser stopped, in characters, or null when its message does not
 * say. Only the number leaves this function. The pattern is held to the end of
 * the message: one that quotes the body ends in `is not valid JSON`, so a body
 * cannot supply a position.
 */
export function stopPosition(error: unknown): number | null {
  const message = error instanceof Error ? error.message : '';
  const match = / JSON at position (\d{1,15})(?: \(line \d+ column \d+\))?$/.exec(message);
  return match ? Number(match[1]) : null;
}

/** The class of a parse failure of `text`, from V8's wording. An unknown wording is `other`. */
export function invalidJsonClass(text: string, error: unknown): InvalidJsonClass {
  if (text.trim() === '') return 'empty';
  const message = error instanceof Error ? error.message : '';
  if (/^(Unexpected end of|Unterminated string)/.test(message)) return 'unexpected-end';
  // A text cut between tokens is worded as a missing token at its very end.
  const position = stopPosition(error);
  if (position !== null && position >= text.length) return 'unexpected-end';
  if (message.startsWith('Bad control character')) return 'bad-control-character';
  if (/^Bad (escaped character|Unicode escape)/.test(message)) return 'bad-escape';
  if (message.startsWith('Unexpected non-whitespace character after JSON')) return 'trailing-data';
  if (/^(Unexpected|Expected|No number|Unterminated|Exponent)| is not valid JSON$/.test(message)) return 'bad-token';
  return 'other';
}

/** The declared `Content-Length`, or null when there is none or it is not a plain number. */
function declaredBytes(request: Request): number | null {
  const header = request.headers.get('content-length');
  return header !== null && /^\d{1,15}$/.test(header) ? Number(header) : null;
}

/**
 * How the bytes read here compare in number with the `Content-Length` seen here.
 * It says nothing of where a difference arose, nor, when they are equal, that
 * the bytes are the ones the client sent.
 */
function arrival(declared: number | null, received: number): 'undeclared' | 'fewer' | 'all' | 'more' {
  if (declared === null) return 'undeclared';
  if (received === declared) return 'all';
  return received < declared ? 'fewer' : 'more';
}

/** The kind of the declared `Content-Type`, never its text. */
function contentKind(request: Request): 'json' | 'other' | 'none' {
  const type = request.headers.get('content-type')?.split(';')[0]!.trim().toLowerCase();
  if (!type) return 'none';
  return type === 'application/json' ? 'json' : 'other';
}

/**
 * The parsed body of `request`, or the 400 to answer when it is not valid JSON.
 * A body that cannot be read at all (the connection was lost) still throws.
 * `answer` builds the 400: `{ detail }`, unless the route has a shape of its own.
 */
export async function readJsonBody(
  request: Request,
  place: Place,
  answer: (text: string, status: number) => NextResponse = createErrorResponse
): Promise<{ body: unknown } | { invalid: NextResponse }> {
  const bytes = new Uint8Array(await request.arrayBuffer());
  // As `request.json()` decodes: UTF-8, without a byte order mark.
  const text = new TextDecoder().decode(bytes);
  try {
    return { body: JSON.parse(text) };
  } catch (error) {
    const declared = declaredBytes(request);
    const fields = [
      `declared=${declared ?? 'none'}`,
      `received=${bytes.byteLength}`,
      `arrived=${arrival(declared, bytes.byteLength)}`,
      `class=${invalidJsonClass(text, error)}`,
      `position=${stopPosition(error) ?? 'none'}`,
      `starts_brace=${bytes[0] === 0x7b}`,
      `ends_brace=${bytes.at(-1) === 0x7d}`,
      `encoding=${request.headers.has('content-encoding')}`,
      `type=${contentKind(request)}`,
      // Last, because a place holds a space: it is the rest of the line.
      `place=${place}`,
    ];
    // One text, not a fields object: `console` prints an object of this many
    // fields over several lines, which the host keeps as separate entries, with
    // other requests' lines between them.
    logLine('warn', `[json-body] refused ${fields.join(' ')}`);
    return { invalid: answer(INVALID_JSON_DETAIL, 400) };
  }
}
