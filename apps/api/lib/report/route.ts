// The wrapper every route handler is exported through (#479).
//
//   export const POST = withReporting(PLACES.x, async function POST(request) { … });
//
// It changes no answer. It does two things on the way out:
//
// - An error that escapes the handler is reported at the handler's place and
//   rethrown in its scrubbed form, already marked as reported. Next answers as
//   it does for any thrown error, what Next logs is the scrubbed shape, and
//   `onRequestError` then finds the mark and sends nothing more.
// - A 5xx answer that `failureAnswer` did not build, from a handler that
//   reported nothing while it ran, is reported here as the named condition
//   `UnreportedServerError` with the status as its code, and counted
//   (unreported.ts). A handler added later is therefore reported even if it
//   forgets to, and the count lets a test suite fail on it.
//
// The answer is returned as it is: a stream is never read or buffered. A
// handler that answers without a promise still does.
import { unstable_rethrow } from 'next/navigation';

import { isFailureAnswer } from './answers';
import { countingReports, isBuiltHere, report, reportCondition, scrubbed, type RequestReports } from './index';
import type { Place } from './places';
import { countUnreported } from './unreported';

export { unreportedCount } from './unreported';

/** The condition the wrapper reports for a 5xx answer the reporter was not told about. */
export const UNREPORTED_SERVER_ERROR = 'UnreportedServerError';

const isServerError = (status: number): boolean => status >= 500 && status <= 599;

export function withReporting<Args extends unknown[], Answer extends Response | Promise<Response>>(
  place: Place,
  handler: (...args: Args) => Answer
): (...args: Args) => Answer {
  return function reporting(...args: Args): Answer {
    const reports: RequestReports = { count: 0 };

    const leaving = <T>(answer: T): T => {
      if (
        answer instanceof Response &&
        isServerError(answer.status) &&
        !isFailureAnswer(answer) &&
        reports.count === 0
      ) {
        countUnreported();
        reportCondition(place, UNREPORTED_SERVER_ERROR, answer.status);
      }
      return answer;
    };

    const escaped = (err: unknown): never => {
      // Next's own control flow (a redirect, a not-found, a bail-out of static
      // rendering) is thrown through the handler and is not a failure.
      unstable_rethrow(err);
      // Already scrubbed and reported, by a wrapper further in.
      if (isBuiltHere(err)) throw err;
      report(place, err);
      throw scrubbed(place, err);
    };

    let answer: Answer;
    try {
      answer = countingReports(reports, () => handler(...args));
    } catch (err) {
      return escaped(err);
    }
    if (answer instanceof Promise) return answer.then(leaving, escaped) as Answer;
    return leaving(answer);
  };
}
