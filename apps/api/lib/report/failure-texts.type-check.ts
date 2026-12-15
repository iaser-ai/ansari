// A type-level check of the failure texts (#479, #489), read by `tsc --noEmit`
// (the `typecheck` task). It is a source file because the tests of this
// package are not typechecked. Nothing imports it and nothing here runs.
//
// Each `@ts-expect-error` below sits on a line that must not compile: a text
// that is not an entry of the table, passed where a failure text is required.
// If the type ever accepted such a string, the directive would be unused, and
// an unused `@ts-expect-error` is itself a compile error.
import type { FacilitatorStreamEvent } from '../facilitator/agent';
import { failureAnswer } from './answers';
import { FAILURE_TEXTS, type FailureText } from './failure-texts';
import { PLACES } from './places';

function neverCalled(error: Error, plain: string): void {
  const place = PLACES.healthGet;
  const failure = { error };
  const openai = { shape: 'openai-error', status: 500, type: 'server_error', code: 'failed' } as const;

  // What compiles: an entry of the table, and no text at all.
  failureAnswer(place, failure, { shape: 'detail', status: 500 }, FAILURE_TEXTS.internalServerError);
  failureAnswer(place, failure, { shape: 'detail', status: 500 });
  failureAnswer(place, failure, { shape: 'sse-error-event' });

  // detail
  // @ts-expect-error a string literal is not a failure text
  failureAnswer(place, failure, { shape: 'detail', status: 500 }, 'Some other wording');
  // @ts-expect-error an error's message is not a failure text
  failureAnswer(place, failure, { shape: 'detail', status: 500 }, error.message);

  // error-string
  // @ts-expect-error a plain string is not a failure text
  failureAnswer(place, failure, { shape: 'error-string', status: 500 }, plain);
  // @ts-expect-error an error's message is not a failure text
  failureAnswer(place, failure, { shape: 'error-string', status: 500 }, error.message);

  // openai-error
  // @ts-expect-error a plain string is not a failure text
  failureAnswer(place, failure, openai, plain);
  // @ts-expect-error an error's message is not a failure text
  failureAnswer(place, failure, openai, error.message);

  // sse-error-event
  // @ts-expect-error a plain string is not a failure text
  failureAnswer(place, failure, { shape: 'sse-error-event' }, plain);
  // @ts-expect-error an error's message is not a failure text
  failureAnswer(place, failure, { shape: 'sse-error-event' }, error.message);

  // appended-text
  // @ts-expect-error a plain string is not a failure text
  failureAnswer(place, failure, { shape: 'appended-text' }, plain);
  // @ts-expect-error an error's message is not a failure text
  failureAnswer(place, failure, { shape: 'appended-text' }, error.message);

  // A text built from an entry and an error is a plain string again.
  // @ts-expect-error a text built in part from an error is not a failure text
  failureAnswer(place, failure, { shape: 'detail', status: 500 }, `${FAILURE_TEXTS.default} ${error.message}`);

  // status-only carries no text.
  const textless = { shape: 'status-only', status: 503, service: 'ansari-backend', timestamp: '' } as const;
  failureAnswer(place, failure, textless);
  // @ts-expect-error the textless answer takes no text, an entry of the table included
  failureAnswer(place, failure, textless, FAILURE_TEXTS.default);

  // The variable itself.
  // @ts-expect-error a plain string is not a failure text
  const text: FailureText = plain;

  // The engine's `error` event.
  const entry: FacilitatorStreamEvent = { type: 'error', data: FAILURE_TEXTS.default, failure };
  // @ts-expect-error a string literal is not a failure text
  const literal: FacilitatorStreamEvent = { type: 'error', data: 'Some other wording', failure };
  // @ts-expect-error an error's message is not a failure text
  const own: FacilitatorStreamEvent = { type: 'error', data: error.message, failure };

  void [text, entry, literal, own];
}

void neverCalled;
