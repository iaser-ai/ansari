// The route wrapper and the failure-answer helper (#479): what leaves a
// wrapped handler, what is reported for it, and how often. Sentry's
// `captureException` is replaced by a spy; the rest of the SDK is its own.
// Markers are assembled at run time, so no source line holds one whole.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@sentry/nextjs', async (importOriginal) =>
  (await import('../failure-answers/sentry-spy')).sentryWithSpy(importOriginal)
);

const requireAdmin = vi.fn();
vi.mock('@/lib/auth/require-admin', () => ({ requireAdmin: (...args: unknown[]) => requireAdmin(...args) }));
vi.mock('@/lib/db/stats', () => ({}));

// The real limiter, with a fault a test can plant in it.
const limiter = vi.hoisted(() => ({ fault: undefined as Error | undefined }));
vi.mock('@/lib/ip-rate-limit', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/ip-rate-limit')>();
  return {
    ...real,
    limitByIp: (...args: Parameters<typeof real.limitByIp>) => {
      if (limiter.fault) throw limiter.fault;
      return real.limitByIp(...args);
    },
  };
});

import { NextRequest, NextResponse } from 'next/server';
import { notFound, redirect } from 'next/navigation';

import { isBuiltHere, isReported, report, resetReportFloor } from '@/lib/report';
import { failureAnswer, isFailureAnswer } from '@/lib/report/answers';
import { FAILURE_TEXTS, type FailureText } from '@/lib/report/failure-texts';
import { PLACES } from '@/lib/report/places';
import { UNREPORTED_SERVER_ERROR, unreportedCount, withReporting, withReportingSync } from '@/lib/report/route';
import { GET as adminStats } from '../../src/app/api/v2/admin/stats/route';
import { onRequestError } from '../../src/instrumentation';
import { middleware } from '../../src/middleware';
import { captureException, reportedPlaces } from '../failure-answers/sentry-spy';
import { expectUnreportedAnswers } from '../setup/unreported-guard';

const MARKER = ['planted', 'marker', 'text'].join('-');
const WINDOW_MS = 60_000;
const PLACE = PLACES.preferencesGet;
const OTHER_PLACE = PLACES.feedbackPost;

/** A driver-shaped failure: markers in its message, its cause and its own properties. */
function failure(): Error {
  const err = new Error(`Failed query: select 1\nparams: ${MARKER}`, { cause: new Error(`cause ${MARKER}`) });
  return Object.assign(err, { code: '57P01', detail: `detail ${MARKER}` });
}

type SentEvent = { name: string; message: string; cause: unknown; tags: unknown; extra: unknown };

function sentEvents(): SentEvent[] {
  return captureException.mock.calls.map(([error, hint]) => ({
    name: (error as Error).name,
    message: (error as Error).message,
    cause: (error as Error).cause,
    tags: (hint as { tags: unknown }).tags,
    extra: (hint as { extra: unknown }).extra,
  }));
}

async function thrownBy(run: () => unknown): Promise<unknown> {
  try {
    await run();
  } catch (err) {
    return err;
  }
  throw new Error('nothing was thrown');
}

let clock = Date.now();
let lines: unknown[][];
let countBefore: number;

beforeEach(() => {
  // Past the window of every earlier test, so the floor holds no event back.
  clock += 2 * WINDOW_MS;
  vi.useFakeTimers({ toFake: ['Date'], now: clock });
  captureException.mockClear();
  lines = [];
  for (const level of ['error', 'warn', 'info', 'log'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push([level, ...args]));
  }
  countBefore = unreportedCount();
});
afterEach(() => {
  limiter.fault = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('withReporting: an error that escapes the handler', () => {
  it('is reported once at the place, and rethrown scrubbed and marked', async () => {
    const original = failure();
    const handler = withReporting(PLACE, async () => {
      throw original;
    });

    const thrown = (await thrownBy(() => handler())) as Error;

    expect(thrown).not.toBe(original);
    expect(isBuiltHere(thrown)).toBe(true);
    expect(isReported(thrown)).toBe(true);
    expect(thrown.name).toBe('Error');
    expect(thrown.message).toBe(`${PLACE} (code 57P01)`);
    expect(thrown.cause).toBeUndefined();
    expect(JSON.stringify([thrown.message, thrown.stack, Object.entries(thrown)])).not.toContain(MARKER);

    expect(reportedPlaces()).toEqual([PLACE]);
    expect(sentEvents()[0]).toMatchObject({ name: 'Error', message: `${PLACE} (code 57P01)`, cause: undefined });
    expect(lines).toEqual([['error', `${PLACE} failed:`, { name: 'Error', code: '57P01' }]]);
    expect(JSON.stringify(captureException.mock.calls) + JSON.stringify(lines)).not.toContain(MARKER);
    expect(unreportedCount()).toBe(countBefore);
  });

  it('an error whose stack or toString throws when read is still reported once and rethrown scrubbed', async () => {
    const stackThrows = Object.assign(failure(), {});
    Object.defineProperty(stackThrows, 'stack', {
      get() {
        throw new Error(`stack ${MARKER}`);
      },
    });
    const toStringThrows = failure();
    toStringThrows.toString = () => {
      throw new Error(`toString ${MARKER}`);
    };

    for (const original of [stackThrows, toStringThrows]) {
      resetReportFloor();
      captureException.mockClear();
      lines.length = 0;
      const handler = withReporting(PLACE, async () => {
        throw original;
      });

      const thrown = (await thrownBy(() => handler())) as Error;

      expect(isBuiltHere(thrown)).toBe(true);
      expect(thrown.message).toBe(`${PLACE} (code 57P01)`);
      expect(thrown.stack).toBe(`Error: ${PLACE} (code 57P01)`);
      expect(reportedPlaces()).toEqual([PLACE]);
      expect(lines).toEqual([['error', `${PLACE} failed:`, { name: 'Error', code: '57P01' }]]);
      expect(JSON.stringify(captureException.mock.calls) + JSON.stringify(lines)).not.toContain(MARKER);
    }
  });

  it('`onRequestError` then sends nothing more for it, and writes no line', async () => {
    const handler = withReporting(PLACE, async () => {
      throw failure();
    });
    const thrown = await thrownBy(() => handler());

    onRequestError(
      thrown,
      { path: '/api/v2/preferences', method: 'GET', headers: {} },
      { routerKind: 'App Router', routePath: '/api/v2/preferences', routeType: 'route', renderSource: undefined, revalidateReason: undefined }
    );

    expect(reportedPlaces()).toEqual([PLACE]);
    expect(lines).toHaveLength(1);
  });

  it('unwrapped, the same error reaches `onRequestError` raw and is reported there instead', async () => {
    // The control for the two tests above: without the wrapper nothing was
    // reported at the handler's place.
    const thrown = await thrownBy(async () => {
      throw failure();
    });
    expect(reportedPlaces()).toEqual([]);

    onRequestError(
      thrown,
      { path: '/api/v2/preferences', method: 'GET', headers: {} },
      { routerKind: 'App Router', routePath: '/api/v2/preferences', routeType: 'route', renderSource: undefined, revalidateReason: undefined }
    );
    expect(reportedPlaces()).toEqual(['uncaught /api/v2/preferences']);
  });

  it('thrown before the first await of a handler without a promise, it is thrown the same way', () => {
    const handler = withReporting(PLACE, (): Response => {
      throw failure();
    });

    let thrown: unknown;
    try {
      handler();
    } catch (err) {
      thrown = err;
    }

    expect(isBuiltHere(thrown)).toBe(true);
    expect((thrown as Error).message).toBe(`${PLACE} (code 57P01)`);
    expect(reportedPlaces()).toEqual([PLACE]);
  });

  it('a value that is no error is reported and rethrown as one', async () => {
    const handler = withReporting(PLACE, async () => {
      throw `a string ${MARKER}`;
    });

    const thrown = (await thrownBy(() => handler())) as Error;

    expect(thrown).toBeInstanceOf(Error);
    expect(thrown.message).toBe(PLACE);
    expect(reportedPlaces()).toEqual([PLACE]);
    expect(JSON.stringify(captureException.mock.calls) + JSON.stringify(lines)).not.toContain(MARKER);
  });

  it('through two wrappers it is reported once, at the inner place', async () => {
    const inner = withReporting(OTHER_PLACE, async () => {
      throw failure();
    });
    const outer = withReporting(PLACE, () => inner());

    const thrown = (await thrownBy(() => outer())) as Error;

    expect(thrown.message).toBe(`${OTHER_PLACE} (code 57P01)`);
    expect(reportedPlaces()).toEqual([OTHER_PLACE]);
    expect(lines).toHaveLength(1);
  });

  it.each([
    ['a redirect', () => redirect('/elsewhere')],
    ['a not-found', () => notFound()],
  ])("Next's own control flow (%s) passes through as it is, unreported", async (_what, leave) => {
    const control = await thrownBy(async () => leave());
    const handler = withReporting(PLACE, async () => {
      throw control;
    });

    expect(await thrownBy(() => handler())).toBe(control);
    expect(isReported(control)).toBe(false);
    expect(reportedPlaces()).toEqual([]);
    expect(lines).toEqual([]);
  });
});

describe('a route exported through the wrapper', () => {
  it('an error outside its own catch is reported at its place and leaves scrubbed', async () => {
    // The admin statistics route checks the caller before its `try`.
    requireAdmin.mockRejectedValue(failure());

    const thrown = (await thrownBy(() => adminStats(new NextRequest('http://localhost/api/v2/admin/stats')))) as Error;

    expect(isBuiltHere(thrown)).toBe(true);
    expect(thrown.message).toBe(`${PLACES.adminStatsGet} (code 57P01)`);
    expect(reportedPlaces()).toEqual([PLACES.adminStatsGet]);
    expect(JSON.stringify(captureException.mock.calls) + JSON.stringify(lines)).not.toContain(MARKER);
  });
});

// The suite guard (tests/setup/unreported-guard.ts) fails a test in which such
// an answer is made; each case below that makes one on purpose says how many.
describe('withReporting: a 5xx answer the helper did not build', () => {
  it('is returned as it is, reported as UnreportedServerError with its status, and counted', async () => {
    expectUnreportedAnswers(1);
    const answer = NextResponse.json({ detail: 'Something failed' }, { status: 503 });
    const handler = withReporting(PLACE, async () => answer);

    const received = await handler();

    expect(received).toBe(answer);
    expect(received.status).toBe(503);
    expect(await received.json()).toEqual({ detail: 'Something failed' });
    expect(unreportedCount()).toBe(countBefore + 1);
    expect(sentEvents()).toEqual([
      {
        name: UNREPORTED_SERVER_ERROR,
        message: `${PLACE} (code 503)`,
        cause: undefined,
        tags: { 'server-error': PLACE },
        extra: { suppressed: 0 },
      },
    ]);
    expect(lines).toEqual([['error', `${PLACE} failed:`, { name: 'UnreportedServerError', code: '503' }]]);
  });

  it.each([500, 502, 599])('covers every status from 500 to 599 (%i)', async (status) => {
    expectUnreportedAnswers(1);
    const handler = withReporting(PLACE, async () => new Response(null, { status }));
    await handler();
    expect(unreportedCount()).toBe(countBefore + 1);
    expect(reportedPlaces()).toEqual([PLACE]);
  });

  it('is counted each time, also when the floor holds its event back', async () => {
    expectUnreportedAnswers(2);
    const handler = withReporting(PLACE, async () => new Response(null, { status: 500 }));
    await handler();
    await handler();
    expect(unreportedCount()).toBe(countBefore + 2);
    expect(reportedPlaces()).toEqual([PLACE]);
    expect(lines).toHaveLength(2);
  });

  it('from a handler without a promise, is still seen, and the answer comes back without one', () => {
    expectUnreportedAnswers(1);
    const answer = new Response(null, { status: 500 });
    const handler = withReporting(PLACE, () => answer);

    expect(handler()).toBe(answer);
    expect(unreportedCount()).toBe(countBefore + 1);
    expect(reportedPlaces()).toEqual([PLACE]);
  });

  it('is reported and counted also when the handler reported the failure itself', async () => {
    expectUnreportedAnswers(1);
    const handler = withReporting(PLACE, async () => {
      await Promise.resolve();
      report(OTHER_PLACE, failure());
      return NextResponse.json({ detail: 'Something failed' }, { status: 500 });
    });

    expect((await handler()).status).toBe(500);
    expect(unreportedCount()).toBe(countBefore + 1);
    expect(reportedPlaces()).toEqual([OTHER_PLACE, PLACE]);
    expect(sentEvents()[1].name).toBe(UNREPORTED_SERVER_ERROR);
  });
});

describe('withReporting: answers it leaves alone', () => {
  it('a 5xx the helper built is one event, not two, and is not counted', async () => {
    const handler = withReporting(PLACE, async () => {
      try {
        throw failure();
      } catch (error) {
        return failureAnswer(PLACE, { error }, { shape: 'detail', status: 500 }, FAILURE_TEXTS.getPreferences);
      }
    });

    const answer = await handler();

    expect(answer.status).toBe(500);
    expect(await answer.json()).toEqual({ detail: 'Failed to get preferences' });
    expect(reportedPlaces()).toEqual([PLACE]);
    expect(lines).toHaveLength(1);
    expect(unreportedCount()).toBe(countBefore);
  });

  it('a helper-built 5xx reported at a shared place is not reported at the handler\'s too', async () => {
    const handler = withReporting(PLACE, async () =>
      failureAnswer(PLACES.authService, { condition: 'ProfileUnavailable' }, { shape: 'detail', status: 503 }, FAILURE_TEXTS.authUnavailable)
    );

    expect((await handler()).status).toBe(503);
    expect(reportedPlaces()).toEqual([PLACES.authService]);
    expect(unreportedCount()).toBe(countBefore);
  });

  it.each([200, 204, 302, 400, 401, 404, 429, 499])('a %i is neither reported nor counted', async (status) => {
    const answer = new Response(null, { status });
    const handler = withReporting(PLACE, async () => answer);

    expect(await handler()).toBe(answer);
    expect(reportedPlaces()).toEqual([]);
    expect(lines).toEqual([]);
    expect(unreportedCount()).toBe(countBefore);
  });

  it('a streamed 200 passes through unread, and its body arrives whole', async () => {
    const encoder = new TextEncoder();
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        if (pulled === 1) controller.enqueue(encoder.encode('first '));
        else if (pulled === 2) controller.enqueue(encoder.encode('second'));
        else controller.close();
      },
    });
    const answer = new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    const handler = withReporting(PLACE, async () => answer);

    const received = await handler();

    expect(received).toBe(answer);
    expect(received.bodyUsed).toBe(false);
    // Nothing read past what the stream itself buffers ahead (one chunk).
    expect(pulled).toBeLessThanOrEqual(1);
    expect(await received.text()).toBe('first second');
    expect(reportedPlaces()).toEqual([]);
    expect(lines).toEqual([]);
  });

  it('passes its arguments through, and what is not a response back', async () => {
    const seen: unknown[] = [];
    const handler = withReporting(PLACE, async (...args: unknown[]) => {
      seen.push(...args);
      return undefined as unknown as Response;
    });
    const request = new Request('http://localhost/api/v2/preferences');
    const context = { params: Promise.resolve({ id: 'x' }) };

    expect(await handler(request, context)).toBeUndefined();
    expect(seen).toEqual([request, context]);
    expect(reportedPlaces()).toEqual([]);
    expect(lines).toEqual([]);
  });
});

describe('failureAnswer: one call reports and builds the answer', () => {
  const read = async (answer: Response) => ({
    status: answer.status,
    contentType: answer.headers.get('content-type'),
    body: await answer.json(),
  });
  const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

  it('detail', async () => {
    const answer = failureAnswer(PLACE, { error: failure() }, { shape: 'detail', status: 500 }, FAILURE_TEXTS.getPreferences);
    expect(isFailureAnswer(answer)).toBe(true);
    expect(await read(answer)).toEqual({
      status: 500,
      contentType: 'application/json',
      body: { detail: 'Failed to get preferences' },
    });
    expect(reportedPlaces()).toEqual([PLACE]);
  });

  it('error-string', async () => {
    const answer = failureAnswer(PLACE, { error: failure() }, { shape: 'error-string', status: 502 }, FAILURE_TEXTS.emptyAnswerRetry);
    expect(isFailureAnswer(answer)).toBe(true);
    expect(await read(answer)).toEqual({ status: 502, contentType: 'application/json', body: { error: 'The model returned an empty answer. Please retry.' } });
    expect(reportedPlaces()).toEqual([PLACE]);
  });

  it('openai-error', async () => {
    const answer = failureAnswer(
      PLACE,
      { error: failure() },
      { shape: 'openai-error', status: 503, type: 'server_error', code: 'auth_unavailable' },
      FAILURE_TEXTS.authUnavailableSentence
    );
    expect(isFailureAnswer(answer)).toBe(true);
    expect(await read(answer)).toEqual({
      status: 503,
      contentType: 'application/json',
      body: { error: { message: 'Authentication service unavailable.', type: 'server_error', code: 'auth_unavailable' } },
    });
    expect(reportedPlaces()).toEqual([PLACE]);
  });

  it('status-only carries no text', async () => {
    const answer = failureAnswer(
      PLACES.healthGet,
      { error: failure() },
      { shape: 'status-only', status: 503, service: 'ansari-backend', timestamp: '2026-01-01T00:00:00.000Z' }
    );
    expect(isFailureAnswer(answer)).toBe(true);
    expect(await read(answer)).toEqual({
      status: 503,
      contentType: 'application/json',
      body: { status: 'error', service: 'ansari-backend', timestamp: '2026-01-01T00:00:00.000Z' },
    });
    expect(reportedPlaces()).toEqual([PLACES.healthGet]);
  });

  it('sse-error-event is one frame of the stream', () => {
    const bytes = failureAnswer(PLACE, { error: failure() }, { shape: 'sse-error-event' }, FAILURE_TEXTS.modelNotConfigured);
    expect(bytes).toBeInstanceOf(Uint8Array);
    const frame = decode(bytes);
    expect(frame.startsWith('data: ')).toBe(true);
    expect(frame.endsWith('\n\n')).toBe(true);
    expect(frame.slice(0, -2)).not.toContain('\n');
    expect(JSON.parse(frame.slice('data: '.length))).toEqual({
      type: 'error',
      message: "Model 'ansari-facilitator-inkling' is not configured on this server (INKLING_API_KEY/TINKER_API_KEY unset).",
    });
    expect(reportedPlaces()).toEqual([PLACE]);
  });

  it('appended-text is a blank line and the text', () => {
    const bytes = failureAnswer(PLACE, { error: failure() }, { shape: 'appended-text' }, FAILURE_TEXTS.unexpectedEndOfStream);
    expect(decode(bytes)).toBe('\n\nError: Unexpected end of stream');
    expect(reportedPlaces()).toEqual([PLACE]);
  });

  it('nothing of the failure is in any answer', async () => {
    const shapes = [
      failureAnswer(PLACES.usersMeGet, { error: failure() }, { shape: 'detail', status: 500 }),
      failureAnswer(PLACES.usersMeDelete, { error: failure() }, { shape: 'error-string', status: 500 }),
      failureAnswer(PLACES.appCheckPost, { error: failure() }, { shape: 'openai-error', status: 500, type: 't', code: 'c' }),
      failureAnswer(PLACES.healthGet, { error: failure() }, { shape: 'status-only', status: 503, service: 's', timestamp: 't' }),
    ];
    const streams = [
      failureAnswer(PLACES.adminStatsGet, { error: failure() }, { shape: 'sse-error-event' }),
      failureAnswer(PLACES.usersLoginPost, { error: failure() }, { shape: 'appended-text' }),
    ];
    const text = [...(await Promise.all(shapes.map((answer) => answer.text()))), ...streams.map(decode)].join('|');
    expect(text).not.toContain(MARKER);
    expect(text).not.toContain('57P01');
    expect(text).not.toContain('Failed query');
    expect(reportedPlaces()).toHaveLength(6);
  });

  it('with no text named, every shape carries the default wording', async () => {
    const DEFAULT = 'Something went wrong. Please try again.';
    expect(FAILURE_TEXTS.default).toBe(DEFAULT);
    expect(await failureAnswer(PLACES.usersMeGet, { error: failure() }, { shape: 'detail', status: 500 }).json()).toEqual({
      detail: DEFAULT,
    });
    expect(
      await failureAnswer(PLACES.usersMeDelete, { error: failure() }, { shape: 'error-string', status: 500 }).json()
    ).toEqual({ error: DEFAULT });
    expect(
      await failureAnswer(
        PLACES.appCheckPost,
        { error: failure() },
        { shape: 'openai-error', status: 500, type: 't', code: 'c' }
      ).json()
    ).toEqual({ error: { message: DEFAULT, type: 't', code: 'c' } });
    expect(decode(failureAnswer(PLACES.adminStatsGet, { error: failure() }, { shape: 'sse-error-event' }))).toBe(
      `data: ${JSON.stringify({ type: 'error', message: DEFAULT })}\n\n`
    );
    expect(decode(failureAnswer(PLACES.usersLoginPost, { error: failure() }, { shape: 'appended-text' }))).toBe(
      `\n\nError: ${DEFAULT}`
    );
  });

  it('a text that is no entry of the table, an error\'s own included, is answered with the default', async () => {
    // Only untyped code can pass one; the cast stands in for it.
    const own = failure().message as FailureText;
    const answers = [
      failureAnswer(PLACES.usersMeGet, { error: failure() }, { shape: 'detail', status: 500 }, own),
      failureAnswer(PLACES.usersMeDelete, { error: failure() }, { shape: 'error-string', status: 500 }, own),
      failureAnswer(PLACES.appCheckPost, { error: failure() }, { shape: 'openai-error', status: 500, type: 't', code: 'c' }, own),
    ];
    const streams = [
      failureAnswer(PLACES.adminStatsGet, { error: failure() }, { shape: 'sse-error-event' }, own),
      failureAnswer(PLACES.usersLoginPost, { error: failure() }, { shape: 'appended-text' }, own),
      failureAnswer(PLACES.feedbackPost, { error: failure() }, { shape: 'appended-text' }, '' as FailureText),
    ];
    const text = [...(await Promise.all(answers.map((answer) => answer.text()))), ...streams.map(decode)];
    for (const one of text) {
      expect(one).toContain('Something went wrong. Please try again.');
      expect(one).not.toContain(MARKER);
    }
  });

  it('a named condition is reported under its name and code, with no error value', () => {
    failureAnswer(PLACE, { condition: 'ProfileUnavailable', code: 503 }, { shape: 'detail', status: 503 }, FAILURE_TEXTS.authUnavailable);
    expect(sentEvents()).toEqual([
      {
        name: 'ProfileUnavailable',
        message: `${PLACE} (code 503)`,
        cause: undefined,
        tags: { 'server-error': PLACE },
        extra: { suppressed: 0 },
      },
    ]);
    expect(lines).toEqual([['error', `${PLACE} failed:`, { name: 'ProfileUnavailable', code: '503' }]]);
  });

  it('the line takes the text and the fields the caller fixes; the event does not', () => {
    failureAnswer(
      PLACE,
      { error: failure(), logAs: 'Get preferences error:', fields: { status: null, attempt: 2 } },
      { shape: 'detail', status: 500 },
      FAILURE_TEXTS.getPreferences
    );
    expect(lines).toEqual([
      ['error', 'Get preferences error:', { name: 'Error', code: '57P01' }, { status: null, attempt: 2 }],
    ]);
    expect(sentEvents()[0].extra).toEqual({ suppressed: 0 });
  });

  it('answers the same when sending the event throws', async () => {
    captureException.mockImplementationOnce(() => {
      throw new Error(`transport down ${MARKER}`);
    });

    const answer = failureAnswer(PLACE, { error: failure() }, { shape: 'detail', status: 500 }, FAILURE_TEXTS.getPreferences);

    expect(await read(answer)).toEqual({
      status: 500,
      contentType: 'application/json',
      body: { detail: 'Failed to get preferences' },
    });
    expect(isFailureAnswer(answer)).toBe(true);
    expect(lines).toEqual([
      ['error', `${PLACE} failed:`, { name: 'Error', code: '57P01' }],
      ['error', 'report send failed:', { place: PLACE, name: 'Error' }],
    ]);
  });

  it('a response it did not build is not marked', () => {
    expect(isFailureAnswer(NextResponse.json({ detail: 'x' }, { status: 500 }))).toBe(false);
    expect(isFailureAnswer(undefined)).toBe(false);
  });
});

describe('withReportingSync: the wrapper of a function that answers without a promise', () => {
  it('passes its arguments through and returns the answer itself, never a promise', () => {
    const answer = NextResponse.next();
    const seen: unknown[] = [];
    const wrapped = withReportingSync(PLACES.middleware, (a: string, b: number) => {
      seen.push(a, b);
      return answer;
    });

    expect(wrapped('x', 2)).toBe(answer);
    expect(seen).toEqual(['x', 2]);
    expect(reportedPlaces()).toEqual([]);
    expect(lines).toEqual([]);
  });

  it('an error that escapes is reported once at the place, and rethrown scrubbed and marked', () => {
    const wrapped = withReportingSync(PLACES.middleware, (): Response => {
      throw failure();
    });

    let thrown: unknown;
    try {
      wrapped();
    } catch (err) {
      thrown = err;
    }

    expect(isBuiltHere(thrown)).toBe(true);
    expect((thrown as Error).message).toBe(`${PLACES.middleware} (code 57P01)`);
    expect((thrown as Error).cause).toBeUndefined();
    expect(reportedPlaces()).toEqual([PLACES.middleware]);
    expect(lines).toEqual([['error', `${PLACES.middleware} failed:`, { name: 'Error', code: '57P01' }]]);
    expect(JSON.stringify([(thrown as Error).stack, captureException.mock.calls, lines])).not.toContain(MARKER);
    expect(unreportedCount()).toBe(countBefore);
  });

  it('an error already scrubbed by a wrapper further in is rethrown as it is, with no second report', () => {
    const inner = withReportingSync(PLACE, (): Response => {
      throw failure();
    });
    const outer = withReportingSync(PLACES.middleware, () => inner());

    let thrown: unknown;
    try {
      outer();
    } catch (err) {
      thrown = err;
    }

    expect((thrown as Error).message).toBe(`${PLACE} (code 57P01)`);
    expect(reportedPlaces()).toEqual([PLACE]);
  });
});

describe('the middleware, exported through the wrapper', () => {
  const request = () => new NextRequest('http://localhost/api/v2/threads', { headers: { 'x-real-ip': '203.0.113.9' } });

  it('answers as before, without a promise, and reports nothing', () => {
    const answer = middleware(request());

    expect(answer).toBeInstanceOf(NextResponse);
    expect(answer.headers.get('x-middleware-next')).toBe('1');
    expect(reportedPlaces()).toEqual([]);
    expect(lines).toEqual([]);
  });

  it('an error escaping the limiter is reported at the middleware\'s place and leaves scrubbed', () => {
    limiter.fault = failure();

    let thrown: unknown;
    try {
      middleware(request());
    } catch (err) {
      thrown = err;
    }

    expect(thrown).not.toBe(limiter.fault);
    expect(isBuiltHere(thrown)).toBe(true);
    expect((thrown as Error).message).toBe('middleware (code 57P01)');
    expect(reportedPlaces()).toEqual(['middleware']);
    expect(lines).toEqual([['error', 'middleware failed:', { name: 'Error', code: '57P01' }]]);
    expect(JSON.stringify([(thrown as Error).stack, captureException.mock.calls, lines])).not.toContain(MARKER);
  });
});

describe('resetReportFloor: a window of its own for a test that counts events', () => {
  it('closes every window, so the next failure at a place is sent with nothing held back', () => {
    report(PLACE, failure());
    report(PLACE, failure());
    expect(reportedPlaces()).toEqual([PLACE]);

    resetReportFloor();
    report(PLACE, failure());

    expect(reportedPlaces()).toEqual([PLACE, PLACE]);
    expect(sentEvents()[1].extra).toEqual({ suppressed: 0 });
    expect(lines).toHaveLength(3);
  });
});
