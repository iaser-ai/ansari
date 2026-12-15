// Shared driver for the failure-answer pins (spec 479, phase 1). A pin records
// what a client receives when a route answers a failure: the status, the
// content type and the shape of the body. Each pin file mocks its own routes'
// dependencies, plants a failure, and hands the response here to be read.
//
// From phase 4 a pin also asserts where the failure was reported: one event,
// at the answer's place, told to the reporter by the code that answers (the
// route wrapper's fallback for an unreported 5xx did not fire). The pin file replaces Sentry's `captureException`
// with the spy of ./sentry-spy; the clock below moves past the reporter's
// window before each test, so an earlier test at the same place holds no
// event back.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

import { unreportedCount } from '@/lib/report/unreported';
import { ANSWERS, type Group, type Shape } from './answers';
import { captureException, reportedPlaces } from './sentry-spy';

/** What a pin compares. */
export interface ReadAnswer {
  status: number;
  /** The media type alone, lower-cased, without parameters. */
  contentType: string | null;
  shape: Shape | 'unrecognised';
}

const isString = (value: unknown): value is string => typeof value === 'string';

function keysOf(value: unknown): string[] {
  return value !== null && typeof value === 'object' ? Object.keys(value).sort() : [];
}

function sameKeys(value: unknown, keys: string[]): boolean {
  return JSON.stringify(keysOf(value)) === JSON.stringify([...keys].sort());
}

function jsonShape(body: unknown): ReadAnswer['shape'] {
  const record = body as Record<string, unknown>;
  if (sameKeys(body, ['detail']) && isString(record.detail)) return 'detail';
  if (sameKeys(body, ['error']) && isString(record.error)) return 'error-string';
  if (sameKeys(body, ['error']) && sameKeys(record.error, ['message', 'type', 'code'])) {
    const error = record.error as Record<string, unknown>;
    if (isString(error.message) && isString(error.type) && isString(error.code)) return 'openai-error';
  }
  if (sameKeys(body, ['status', 'service', 'timestamp']) && record.status === 'error') return 'status-only';
  return 'unrecognised';
}

/** The JSON of every `data:` frame of an event stream, in order. */
export function sseFrames(text: string): unknown[] {
  return text
    .split('\n\n')
    .filter((frame) => frame.startsWith('data: '))
    .map((frame) => JSON.parse(frame.slice('data: '.length)));
}

const APPENDED_FAILURE = /\n\nError: \S[\s\S]*$/;

function streamShape(text: string): ReadAnswer['shape'] {
  const frames = text.includes('data: ') ? sseFrames(text) : [];
  const last = frames.at(-1) as Record<string, unknown> | undefined;
  if (last && sameKeys(last, ['type', 'message']) && last.type === 'error' && isString(last.message)) {
    return 'sse-error-event';
  }
  if (APPENDED_FAILURE.test(text)) return 'appended-text';
  return 'unrecognised';
}

/** Read a response to its end (a stream included) and say what a client received. */
export async function readAnswer(response: Response): Promise<ReadAnswer> {
  const header = response.headers.get('content-type');
  const contentType = header ? header.split(';')[0].trim().toLowerCase() : null;
  const text = await response.text();
  if (contentType === 'application/json') {
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return { status: response.status, contentType, shape: 'unrecognised' };
    }
    return { status: response.status, contentType, shape: jsonShape(body) };
  }
  return { status: response.status, contentType, shape: streamShape(text) };
}

export function jsonRequest(
  url: string,
  method: string,
  body?: unknown,
  headers: Record<string, string> = {}
): NextRequest {
  return new NextRequest(`http://localhost${url}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
  });
}

export function routeContext(id: string) {
  return { params: Promise.resolve({ id }) };
}

/** The failure every pin plants. */
export function plantedFailure(): Error {
  return new Error('planted failure');
}

/** The reporter's window for events at one place (60 s), which each test starts beyond. */
const REPORT_WINDOW_MS = 60_000;
let clock = Date.now();

/**
 * One test per answer of `group` in the list, each run by the pin file's own
 * runner of the same id; and one test that the file's runners and the list
 * name the same answers, so neither can drift from the other.
 */
export function pinGroup(group: Group, runners: Record<string, () => Promise<Response>>): void {
  const answers = ANSWERS.filter((answer) => answer.group === group);

  describe(`failure answers: ${group}`, () => {
    beforeEach(() => {
      clock += 2 * REPORT_WINDOW_MS;
      vi.useFakeTimers({ toFake: ['Date'], now: clock });
      captureException.mockClear();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('has a runner for every listed answer, and no other', () => {
      expect(Object.keys(runners).sort()).toEqual(answers.map((answer) => answer.id).sort());
      expect(answers.length).toBeGreaterThan(0);
    });

    for (const answer of answers) {
      it(`${answer.id}: ${answer.method} ${answer.route} answers ${answer.status} as ${answer.shape}`, async () => {
        const run = runners[answer.id];
        expect(run, `no runner for ${answer.id}`).toBeTypeOf('function');
        const unreportedBefore = unreportedCount();
        const read = await readAnswer(await run());
        expect(read).toEqual({
          status: answer.status,
          contentType: answer.contentType,
          shape: answer.shape,
        });
        if (answer.place !== undefined) {
          expect(reportedPlaces()).toEqual([answer.place]);
          expect(unreportedCount() - unreportedBefore).toBe(0);
        }
      });
    }
  });
}
