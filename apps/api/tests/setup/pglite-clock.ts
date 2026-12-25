// Keeps pglite rows in the order they were written, as production's are (#558).
//
// PostgreSQL's now() has microseconds, so two statements, one awaited after the
// other, are very unlikely to share a `created_at`: observed, not guaranteed
// (20,000 separate inserts gave 20,000 distinct values). pglite's now() is
// JavaScript's Date.now(), whole milliseconds: with the model mocked, a question
// and its answer often share one, and `ORDER BY created_at, id` then returns
// them in the order of their random ids.
//
// So here a pglite call returns only once the millisecond it ended in is over,
// and the next one starts in a later one. Rows of ONE transaction still share
// their now(), as they do in PostgreSQL: a test must not rely on their order.
//
// Limit: under `vi.useFakeTimers` with a faked Date, pglite reads the faked
// clock, so rows tie until the test moves it.
import { PGlite } from '@electric-sql/pglite';

const INSTALLED = Symbol.for('ansari.api.tests.pglite-clock-installed');

// Taken before any test can fake Date: waiting on a frozen clock would never end.
const realNow = Date.now.bind(Date);

type AsyncMethod = (this: PGlite, ...args: unknown[]) => Promise<unknown>;

function endInALaterMillisecond(method: AsyncMethod): AsyncMethod {
  return async function (...args) {
    try {
      return await method.apply(this, args);
    } finally {
      const end = realNow();
      while (realNow() === end); // under 1 ms; a timer would round it up and can be faked
    }
  };
}

const proto = PGlite.prototype as unknown as Record<'query' | 'exec' | 'transaction', AsyncMethod> & {
  [INSTALLED]?: true;
};
if (!proto[INSTALLED]) {
  proto[INSTALLED] = true;
  for (const name of ['query', 'exec', 'transaction'] as const) {
    proto[name] = endInALaterMillisecond(proto[name]);
  }
}
