// The one builder of failure answers (#479). A failure answer is a 5xx answer,
// or a failure signalled inside a streamed answer whose status was already
// sent. `failureAnswer` reports the failure at its place and returns the answer
// in the shape that place already uses, so a route cannot answer a failure
// without reporting it, or report it without answering.
//
// The shapes are the ones in use, and no other:
//
//   detail            `{ detail: text }`
//   error-string      `{ error: text }`
//   openai-error      `{ error: { message: text, type, code } }`
//   status-only       `{ status: 'error', service, timestamp }`, which has no text
//   sse-error-event   the event-stream frame `{ type: 'error', message: text }`
//   appended-text     a blank line and `Error: text`, appended to a streamed body
//
// The first four are responses, marked so the route wrapper (route.ts) knows
// the helper built them; the last two are the bytes to write to a stream.
//
// The text is a failure text (failure-texts.ts): an entry of the one table of
// wordings, the default when none is named. It is never an error's own text.
import { NextResponse } from 'next/server';

import { createErrorResponse } from '../error-response';
import { FAILURE_TEXTS, isFailureText, type FailureText } from './failure-texts';
import { report, reportCondition, type ReportOptions } from './index';
import type { Place } from './places';

/**
 * What failed: the caught error, or a named condition where there is no error
 * value. `logAs` and `fields` are its log line's, as `report` takes them.
 */
export type Failure = ({ error: unknown } | { condition: string; code?: string | number }) & ReportOptions;

/**
 * The failure of an engine `error` event, as a route reports it. The event's
 * type requires the field; an event built without one (a test fixture, which
 * nothing typechecks) is reported as a named condition.
 */
export function engineFailure(
  failure: { error: unknown } | { condition: string } | undefined
): { error: unknown } | { condition: string } {
  return failure ?? { condition: 'FacilitatorErrorWithoutCause' };
}

/** The statuses a failure answer has. */
export type FailureStatus = 500 | 502 | 503;

export type JsonFailure =
  | { shape: 'detail'; status: FailureStatus }
  | { shape: 'error-string'; status: FailureStatus }
  | { shape: 'openai-error'; status: FailureStatus; type: string; code: string };

export type TextlessFailure = { shape: 'status-only'; status: FailureStatus; service: string; timestamp: string };

export type StreamFailure = { shape: 'sse-error-event' } | { shape: 'appended-text' };

const built = new WeakSet<object>();

/** True for a response `failureAnswer` built. */
export function isFailureAnswer(answer: unknown): boolean {
  return typeof answer === 'object' && answer !== null && built.has(answer);
}

function tell(place: Place, failure: Failure): void {
  const options: ReportOptions = {
    ...(failure.logAs !== undefined && { logAs: failure.logAs }),
    ...(failure.fields !== undefined && { fields: failure.fields }),
  };
  if ('condition' in failure) reportCondition(place, failure.condition, failure.code, options);
  else report(place, failure.error, options);
}

function marked(answer: NextResponse): NextResponse {
  built.add(answer);
  return answer;
}

const encoder = new TextEncoder();

/**
 * Reports `failure` at `place` and returns the answer for it, in the shape
 * `as` names: a response for the JSON shapes and the textless one, the bytes
 * to write for the two stream shapes. `text` is the wording the client is
 * given: an entry of `FAILURE_TEXTS`, the default when left out. A value that
 * is not an entry (it can only arrive untyped) is answered with the default.
 */
export function failureAnswer(place: Place, failure: Failure, as: TextlessFailure): NextResponse;
export function failureAnswer(place: Place, failure: Failure, as: JsonFailure, text?: FailureText): NextResponse;
export function failureAnswer(place: Place, failure: Failure, as: StreamFailure, text?: FailureText): Uint8Array;
export function failureAnswer(
  place: Place,
  failure: Failure,
  as: TextlessFailure | JsonFailure | StreamFailure,
  wording?: FailureText
): NextResponse | Uint8Array {
  tell(place, failure);
  const text = isFailureText(wording) ? wording : FAILURE_TEXTS.default;
  switch (as.shape) {
    case 'detail':
      return marked(createErrorResponse(text, as.status));
    case 'error-string':
      return marked(NextResponse.json({ error: text }, { status: as.status }));
    case 'openai-error':
      return marked(
        NextResponse.json({ error: { message: text, type: as.type, code: as.code } }, { status: as.status })
      );
    case 'status-only':
      return marked(
        NextResponse.json({ status: 'error', service: as.service, timestamp: as.timestamp }, { status: as.status })
      );
    case 'sse-error-event':
      return encoder.encode(`data: ${JSON.stringify({ type: 'error', message: text })}\n\n`);
    case 'appended-text':
      return encoder.encode(`\n\nError: ${text}`);
  }
}
