// Run only by ../unreported-guard.test.ts, in a run of its own: two of these
// cases are meant to fail, which is what that test asserts. The name does not
// end in `.test.ts`, so the suite never picks this file up.
import { it, vi } from 'vitest';
import { failureAnswer } from '@/lib/report/answers';
import { withReporting } from '@/lib/report/route';

// Not imported from ../unreported-guard: importing that file would install the
// guard here, and this run must show that the suite's configuration does. This
// writes the slot `expectUnreportedAnswers` writes.
function expectUnreportedAnswers(count: number): void {
  (globalThis as Record<symbol, unknown>)[Symbol.for('ansari.api.tests.unreported-answers-expected')] = count;
}

vi.mock('@sentry/nextjs', () => ({ captureException: vi.fn() }));

const PLACE = 'GET /api/guard-fixture' as never;
const handBuilt = withReporting(PLACE, async () => Response.json({ detail: 'failed' }, { status: 500 }));
const helperBuilt = withReporting(PLACE, async () =>
  failureAnswer(PLACE, { condition: 'FixtureFailure' }, { shape: 'detail', status: 500 }, 'failed')
);

it('trips: a 5xx built by hand', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  await handBuilt();
});

it('passes: the same answer, declared', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  expectUnreportedAnswers(1);
  await handBuilt();
});

it('passes: a 5xx built by the helper', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  await helperBuilt();
});

it('trips: one declared, none made', () => {
  expectUnreportedAnswers(1);
});

it('passes: the declaration of the test before does not carry over', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  await helperBuilt();
});

it('trips: after the modules were reset, the new copy of the counter is read', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.resetModules();
  const fresh = await import('@/lib/report/route');
  await fresh.withReporting(PLACE, async () => new Response(null, { status: 503 }))();
});
