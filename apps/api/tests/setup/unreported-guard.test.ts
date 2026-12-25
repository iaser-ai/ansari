// The suite guard (./unreported-guard.ts, a vitest setup file) is itself
// checked here: that it is installed in this run, that it fails a test whose
// handler answers a 5xx without the helper, and that loading it did not load
// `@sentry/nextjs` ahead of a test's mock.
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { startVitest } from 'vitest/node';

vi.mock('@sentry/nextjs', () => ({ captureException: vi.fn() }));

const API_ROOT = path.resolve(__dirname, '../..');

describe('the unreported-answer guard', () => {
  it('is installed by the suite config, not only by this file', async () => {
    // This file never imports the guard: the marker is there only if vitest
    // ran it as a setup file.
    expect((globalThis as Record<symbol, unknown>)[Symbol.for('ansari.api.tests.unreported-guard-installed')]).toBe(true);
    const { default: config } = await import('../../vitest.config');
    expect((config as { test: { setupFiles: string[] } }).test.setupFiles).toContain('./tests/setup/unreported-guard.ts');
  });

  it('a partial mock of @sentry/nextjs is what the report module gets: the guard loaded neither before the test did', async () => {
    const sentry = await import('@sentry/nextjs');
    expect(Object.keys(sentry)).toEqual(['captureException']);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { report } = await import('@/lib/report');
    report('GET /api/guard-isolation' as never, new Error('probe'));
    expect(vi.mocked(sentry.captureException)).toHaveBeenCalledTimes(1);
  });

  it('fails exactly the tests whose handler answered a 5xx without the helper, or declared one that was not made', async () => {
    const outcomes: Record<string, { state: string | undefined; errors: string[] }> = {};
    const vitest = await startVitest(
      'test',
      ['tests/setup/fixtures/unreported-guard.fixture.ts'],
      {
        root: API_ROOT,
        config: path.join(API_ROOT, 'vitest.config.ts'),
        include: ['tests/setup/fixtures/unreported-guard.fixture.ts'],
        watch: false,
        coverage: { enabled: false },
        reporters: [
          {
            onTestCaseResult(testCase: { name: string; result(): { state: string; errors?: readonly { message: string }[] } }) {
              const result = testCase.result();
              outcomes[testCase.name] = { state: result.state, errors: (result.errors ?? []).map((e) => e.message) };
            },
          },
        ],
      },
    );
    await vitest.close();

    expect(Object.fromEntries(Object.entries(outcomes).map(([name, o]) => [name, o.state]))).toEqual({
      'trips: a 5xx built by hand': 'failed',
      'passes: the same answer, declared': 'passed',
      'passes: a 5xx built by the helper': 'passed',
      'trips: one declared, none made': 'failed',
      'passes: the declaration of the test before does not carry over': 'passed',
      'trips: after the modules were reset, the new copy of the counter is read': 'failed',
    });
    const message = (name: string) => outcomes[name]!.errors.join('\n');
    expect(message('trips: a 5xx built by hand')).toMatch(/unreported guard: 1 answer\(s\).*; 0 expected/s);
    expect(message('trips: one declared, none made')).toMatch(/unreported guard: 0 answer\(s\).*; 1 expected/s);
    expect(message('trips: after the modules were reset, the new copy of the counter is read')).toMatch(
      /unreported guard: 1 answer\(s\).*; 0 expected/s,
    );
    // A nested run must not leave this process marked as failed.
    process.exitCode = undefined;
  }, 120_000);
});
