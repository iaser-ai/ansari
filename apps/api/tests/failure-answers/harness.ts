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
//
// From phase 9 a pin also asserts the answer's text: the entry of the failure
// texts table the list names for it (`null` for the answer that has none).
// Each answer is then run again with failures of other kinds, whose message,
// cause and properties carry markers: the text must be the same every time,
// and nothing of any failure may be in what the client receives. A pin file
// may also name runs through the real engine with a failing model beneath its
// routes; those are held to the same.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

import { FAILURE_TEXTS, isFailureText } from '@/lib/report/failure-texts';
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
const APPENDED_MARK = '\n\nError: ';

function streamShape(text: string): ReadAnswer['shape'] {
  const frames = text.includes('data: ') ? sseFrames(text) : [];
  const last = frames.at(-1) as Record<string, unknown> | undefined;
  if (last && sameKeys(last, ['type', 'message']) && last.type === 'error' && isString(last.message)) {
    return 'sse-error-event';
  }
  if (APPENDED_FAILURE.test(text)) return 'appended-text';
  return 'unrecognised';
}

/** The failure's text in a body of `shape`: `null` where the shape has none. */
function failureTextOf(shape: ReadAnswer['shape'], raw: string): string | null {
  switch (shape) {
    case 'detail':
      return (JSON.parse(raw) as { detail: string }).detail;
    case 'error-string':
      return (JSON.parse(raw) as { error: string }).error;
    case 'openai-error':
      return (JSON.parse(raw) as { error: { message: string } }).error.message;
    case 'sse-error-event':
      return (sseFrames(raw).at(-1) as { message: string }).message;
    case 'appended-text':
      return raw.slice(raw.lastIndexOf(APPENDED_MARK) + APPENDED_MARK.length);
    default:
      return null;
  }
}

/** Everything a client received: what a pin compares, the failure's text, and every byte of the body. */
interface Received {
  read: ReadAnswer;
  text: string | null;
  raw: string;
}

async function receive(response: Response): Promise<Received> {
  const header = response.headers.get('content-type');
  const contentType = header ? header.split(';')[0].trim().toLowerCase() : null;
  const raw = await response.text();
  let shape: ReadAnswer['shape'];
  if (contentType === 'application/json') {
    try {
      shape = jsonShape(JSON.parse(raw));
    } catch {
      shape = 'unrecognised';
    }
  } else {
    shape = streamShape(raw);
  }
  return { read: { status: response.status, contentType, shape }, text: failureTextOf(shape, raw), raw };
}

/** Read a response to its end (a stream included) and say what a client received. */
export async function readAnswer(response: Response): Promise<ReadAnswer> {
  return (await receive(response)).read;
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

/**
 * The kinds of failure a pin is run with. `plain` is the one the pins of
 * status, shape and text use. The other two differ from it and from each
 * other in type, message, cause, code and properties, and carry markers.
 */
type Plant = 'plain' | 'driver' | 'network';
let plant: Plant = 'plain';

// Assembled at run time, so no source line holds a marker whole.
const marker = (where: string) => ['planted', 'marker', where].join('-');

/** What must never reach a client: every marker, and each planted failure's type, message and code. */
const FAILURE_TRACES = [
  marker('message'),
  marker('cause'),
  marker('detail'),
  marker('network'),
  'planted failure',
  'Failed query',
  '57P01',
  'socket hang up',
  'ECONNRESET',
  'TypeError',
];

/** The failure a pin plants: of the kind the running test chose. */
export function plantedFailure(): Error {
  if (plant === 'driver') {
    const err = new Error(`Failed query: select 1\nparams: ${marker('message')}`, {
      cause: new Error(`cause ${marker('cause')}`),
    });
    return Object.assign(err, { code: '57P01', detail: `detail ${marker('detail')}` });
  }
  if (plant === 'network') {
    return Object.assign(new TypeError(`socket hang up ${marker('network')}`), { code: 'ECONNRESET' });
  }
  return new Error('planted failure');
}

/** A run through the real engine beneath a route, and the listed answer whose status, type and shape it has. */
export interface BeneathRun {
  /** The id of the listed answer this run answers as. */
  as: string;
  run: () => Promise<Response>;
}

/** The reporter's window for events at one place (60 s), which each test starts beyond. */
const REPORT_WINDOW_MS = 60_000;
let clock = Date.now();

/**
 * One test per answer of `group` in the list, each run by the pin file's own
 * runner of the same id; and one test that the file's runners and the list
 * name the same answers, so neither can drift from the other.
 */
export function pinGroup(
  group: Group,
  runners: Record<string, () => Promise<Response>>,
  beneath: Record<string, BeneathRun> = {}
): void {
  const answers = ANSWERS.filter((answer) => answer.group === group);

  /** Runs `run` with failures of `kind`, past the window of the run before. */
  const receivedWith = async (kind: Plant, run: () => Promise<Response>): Promise<Received> => {
    plant = kind;
    clock += 2 * REPORT_WINDOW_MS;
    vi.setSystemTime(clock);
    return receive(await run());
  };
  const expectNoTrace = (received: Received): void => {
    for (const trace of FAILURE_TRACES) expect(received.raw).not.toContain(trace);
  };

  describe(`failure answers: ${group}`, () => {
    beforeEach(() => {
      plant = 'plain';
      clock += 2 * REPORT_WINDOW_MS;
      vi.useFakeTimers({ toFake: ['Date'], now: clock });
      captureException.mockClear();
    });
    afterEach(() => {
      plant = 'plain';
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
        const { read, text } = await receive(await run());
        expect(read).toEqual({
          status: answer.status,
          contentType: answer.contentType,
          shape: answer.shape,
        });
        expect(text).toBe(answer.text);
        if (answer.place !== undefined) {
          expect(reportedPlaces()).toEqual([answer.place]);
          expect(unreportedCount() - unreportedBefore).toBe(0);
        }
      });

      it(`${answer.id}: the text is the same whatever failed`, async () => {
        const first = await receivedWith('driver', runners[answer.id]);
        const second = await receivedWith('network', runners[answer.id]);
        expect(first.read).toEqual(second.read);
        expect([first.text, second.text]).toEqual([answer.text, answer.text]);
      });

      it(`${answer.id}: nothing of the failure is in the answer, and its text is an entry of the table`, async () => {
        for (const kind of ['driver', 'network'] as const) {
          const received = await receivedWith(kind, runners[answer.id]);
          expectNoTrace(received);
          if (answer.shape === 'status-only') expect(received.text).toBeNull();
          else expect(isFailureText(received.text)).toBe(true);
        }
      });
    }

    for (const [name, { as, run }] of Object.entries(beneath)) {
      it(`through the engine, ${name}: the default text whatever failed, and nothing of the failure`, async () => {
        const answer = answers.find((listed) => listed.id === as);
        expect(answer, `no listed answer ${as}`).toBeDefined();
        for (const kind of ['plain', 'driver', 'network'] as const) {
          const received = await receivedWith(kind, run);
          expect(received.read).toEqual({
            status: answer?.status,
            contentType: answer?.contentType,
            shape: answer?.shape,
          });
          expect(received.text).toBe(FAILURE_TEXTS.default);
          expectNoTrace(received);
        }
      });
    }
  });
}
