// The suite guard for #479: every test in apps/api fails when a wrapped
// handler answered a 5xx that the failure helper did not build, unless the
// test said how many such answers it makes on purpose.
//
// The route wrapper (lib/report/route.ts) counts those answers in
// lib/report/unreported.ts. That leaf imports nothing, and it is the only
// module this file loads: a setup file runs before the test file's imports,
// so anything it loaded for real would already be in the registry when a test
// mocks it (`vi.mock('@sentry/nextjs', …)` would arrive too late). The leaf is
// read with a dynamic import in each hook, because a test that calls
// `vi.resetModules()` gets a new copy of it, with a counter of its own.
//
// Limit: a test that resets the modules twice, with the 5xx between the two
// resets, leaves its count in a copy neither hook reads.
import { afterEach, beforeEach } from 'vitest';

const EXPECTED = Symbol.for('ansari.api.tests.unreported-answers-expected');
const INSTALLED = Symbol.for('ansari.api.tests.unreported-guard-installed');

type Slots = { [EXPECTED]?: number; [INSTALLED]?: true };
const slots = globalThis as Slots;

/**
 * Called by a test that makes a wrapped handler answer a 5xx without the
 * helper on purpose: exactly `count` such answers are expected in this test.
 */
export function expectUnreportedAnswers(count: number): void {
  slots[EXPECTED] = count;
}

type Reading = { read: () => number; at: number };

async function reading(): Promise<Reading> {
  const { unreportedCount } = await import('@/lib/report/unreported');
  return { read: unreportedCount, at: unreportedCount() };
}

if (!slots[INSTALLED]) {
  slots[INSTALLED] = true;
  let before: Reading | undefined;

  beforeEach(async () => {
    delete slots[EXPECTED];
    before = await reading();
  });

  afterEach(async () => {
    const after = await reading();
    const start = before;
    before = undefined;
    if (!start) throw new Error('unreported guard: no reading was taken before this test');
    // The same copy: what it gained. A new copy (the modules were reset): all
    // it holds, plus what the first copy gained before it was replaced.
    const moved = after.read === start.read ? after.at - start.at : after.at + (start.read() - start.at);
    const expected = slots[EXPECTED] ?? 0;
    delete slots[EXPECTED];
    if (moved !== expected) {
      throw new Error(
        `unreported guard: ${moved} answer(s) with a 5xx status left a wrapped handler without going through ` +
          `failureAnswer (lib/report/answers.ts) in this test; ${expected} expected. ` +
          'Build the answer with failureAnswer, or call expectUnreportedAnswers(n) in a test that does this on purpose.'
      );
    }
  });
}
