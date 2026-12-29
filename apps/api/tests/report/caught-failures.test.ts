// Failures that are caught in `lib/` and answer no 5xx (#479): each is reported
// at a place of its own, once, as a name and a code, and under the floor. The
// thread-naming job and the pending account deletion are held by
// tests/sentry/report-paths.test.ts and tests/auth/resolve-user.test.ts.
// The marker is assembled at run time, so no source line holds it whole.
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@sentry/nextjs', async (importOriginal) =>
  (await import('../failure-answers/sentry-spy')).sentryWithSpy(importOriginal)
);

const insert = vi.fn();
vi.mock('@/lib/db/index', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/db/index')>()),
  db: { insert: (...args: unknown[]) => insert(...args) },
}));

import { onPoolError } from '@/lib/db/index';
import { persistOrphanToolCalls } from '@/lib/db/threads';
import { resetReportFloor } from '@/lib/report';
import { PLACES } from '@/lib/report/places';
import { captureException, reportedPlaces } from '../failure-answers/sentry-spy';

const MARKER = ['planted', 'marker', 'text'].join('-');

function failure(): Error {
  const err = new Error(`Failed query: insert\nparams: ${MARKER}`, { cause: new Error(`cause ${MARKER}`) });
  return Object.assign(err, { code: '57P01', detail: `detail ${MARKER}` });
}

const hintAt = (place: string, suppressed: number) => ({
  level: 'error',
  tags: { 'server-error': place },
  extra: { suppressed },
});

let lines: unknown[][];

beforeEach(() => {
  vi.clearAllMocks();
  // Every test starts with the reporter's windows closed, so an event count is this test's own.
  resetReportFloor();
  lines = [];
  for (const level of ['error', 'warn'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push([level, ...args]));
  }
});

describe('the tool records of a turn with no answer cannot be stored', () => {
  const turn = {
    threadId: 'thread-1',
    reason: 'error' as const,
    source: 'web' as const,
    client: null,
    toolCalls: [{ type: 'tool_use' as const, id: 'tool-1', name: 'search_quran', input: {} }],
    provenance: undefined,
  };

  it('is reported once at its place, with the ids and the count, and does not throw', async () => {
    insert.mockImplementation(() => {
      throw failure();
    });

    await expect(persistOrphanToolCalls(turn)).resolves.toBeUndefined();

    expect(captureException).toHaveBeenCalledTimes(1);
    const [error, hint] = captureException.mock.calls[0];
    expect((error as Error).message).toBe(`${PLACES.toolCallsOrphanPersist} (code 57P01)`);
    expect(hint).toStrictEqual(hintAt(PLACES.toolCallsOrphanPersist, 0));
    expect(lines).toEqual([
      [
        'error',
        '[tool-calls] orphan persist failed',
        { name: 'Error', code: '57P01' },
        { threadId: 'thread-1', reason: 'error', recordCount: 1 },
      ],
    ]);
    expect(JSON.stringify([captureException.mock.calls, lines])).not.toContain(MARKER);
  });

  it('a second failure inside the window sends nothing and is still logged', async () => {
    insert.mockImplementation(() => {
      throw failure();
    });

    await persistOrphanToolCalls(turn);
    await persistOrphanToolCalls(turn);

    expect(reportedPlaces()).toEqual([PLACES.toolCallsOrphanPersist]);
    expect(lines).toHaveLength(2);
  });

  it('a turn that dispatched no tool writes nothing and reports nothing', async () => {
    await persistOrphanToolCalls({ ...turn, toolCalls: undefined });

    expect(insert).not.toHaveBeenCalled();
    expect(reportedPlaces()).toEqual([]);
    expect(lines).toEqual([]);
  });
});

describe('an idle database connection is lost', () => {
  it('is reported once at its place, as a name and a code', () => {
    onPoolError(Object.assign(new Error(`terminating connection ${MARKER}`), { code: '57P01' }));

    expect(captureException).toHaveBeenCalledTimes(1);
    const [error, hint] = captureException.mock.calls[0];
    expect((error as Error).message).toBe(`${PLACES.dbIdleClient} (code 57P01)`);
    expect(hint).toStrictEqual(hintAt(PLACES.dbIdleClient, 0));
    expect(lines).toEqual([['error', '[db] idle client error', { name: 'Error', code: '57P01' }]]);
    expect(JSON.stringify([captureException.mock.calls, lines])).not.toContain(MARKER);
  });

  it('a pool that loses every connection at once sends one event, and logs each', () => {
    for (let i = 0; i < 10; i++) onPoolError(Object.assign(new Error('terminating connection'), { code: '57P01' }));

    expect(reportedPlaces()).toEqual([PLACES.dbIdleClient]);
    expect(lines).toHaveLength(10);
  });
});
