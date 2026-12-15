// The count of 5xx answers that left a wrapped handler without having been
// built by the failure helper (#479). The route wrapper (route.ts) adds to it and reports
// the answer itself; a test suite reads it to fail on any such answer.
//
// This file imports nothing, so reading the count loads neither the reporter
// nor `@sentry/nextjs`.

let count = 0;

/** One more 5xx answer the helper did not build. */
export function countUnreported(): void {
  count += 1;
}

/** How many such answers this process has seen. */
export function unreportedCount(): number {
  return count;
}
