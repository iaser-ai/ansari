// A request body that is not valid JSON (#648): 400, nothing reported, and one
// line with the sizes and the class of the failure, never a word of the body.
import { format } from 'node:util';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const sentry = vi.hoisted(() => ({ captureException: vi.fn(), captureMessage: vi.fn(), setTag: vi.fn() }));
vi.mock('@sentry/nextjs', () => sentry);
vi.mock('@/lib/auth/require-user', () => ({ requireUser: async () => ({ user: { id: 'user-1' } }) }));
vi.mock('@/lib/ai/thread-naming', () => ({ maybeGenerateThreadName: vi.fn() }));
vi.mock('@/lib/facilitator/agent', () => ({
  runFacilitator: async function* () {
    yield { type: 'text', data: 'an answer' };
    yield { type: 'done', data: '', toolCalls: [] };
  },
}));
const db = vi.hoisted(() => ({
  findThreadById: vi.fn(),
  updateThread: vi.fn(),
  createMessage: vi.fn(),
  findMessagesByThread: vi.fn(),
}));
const setPreferences = vi.hoisted(() => vi.fn());
const upsertFeedback = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db/preferences', () => ({ setPreferences, getPreferences: vi.fn() }));
vi.mock('@/lib/db/feedback', () => ({ upsertFeedback }));
vi.mock('@/lib/db/threads', () => ({
  ...db,
  createThread: vi.fn(),
  findMessageInOwnedThread: vi.fn(),
  deleteThread: vi.fn(),
  getThreadWithMessages: vi.fn(),
  persistOrphanToolCalls: vi.fn(),
}));

import { resetEnvCache } from '@/lib/config';
import { invalidJsonClass, stopPosition } from '@/lib/json-body';
import { resetReportFloor } from '@/lib/report';
import { POST as appCheck } from '../src/app/api/v2/app-check/route';
import { POST as feedback } from '../src/app/api/v2/feedback/route';
import { POST as mcpComplete } from '../src/app/api/v2/mcp-complete/route';
import { PUT as preferences } from '../src/app/api/v2/preferences/route';
import { PATCH, POST } from '../src/app/api/v2/threads/[id]/route';
import { POST as chat } from '../src/app/api/v2/threads/[id]/chat/route';
import { POST as name } from '../src/app/api/v2/threads/[id]/name/route';
import { installMcpKeyStub, withMcpKey } from './helpers/mcp-key';

const MARKER = ['planted', 'marker', 'text'].join('-');
const LEVELS = ['error', 'warn', 'info', 'log', 'debug'] as const;
const context = { params: Promise.resolve({ id: 'thread-1' }) };

/** `key` is where the route's own 4xx answers carry their text. */
const ROUTES = [
  { place: 'POST /api/v2/threads/[id]', method: 'POST', handler: POST, key: 'detail' },
  { place: 'PATCH /api/v2/threads/[id]', method: 'PATCH', handler: PATCH, key: 'detail' },
  { place: 'POST /api/v2/threads/[id]/chat', method: 'POST', handler: chat, key: 'detail' },
  { place: 'POST /api/v2/threads/[id]/name', method: 'POST', handler: name, key: 'detail' },
  { place: 'PUT /api/v2/preferences', method: 'PUT', handler: preferences, key: 'detail' },
  { place: 'POST /api/v2/feedback', method: 'POST', handler: feedback, key: 'detail' },
  { place: 'POST /api/v2/app-check', method: 'POST', handler: appCheck, key: 'detail' },
  { place: 'POST /api/v2/mcp-complete', method: 'POST', handler: mcpComplete, key: 'error' },
];

function request(method: string, body: BodyInit, headers: Record<string, string> = {}): NextRequest {
  return new NextRequest('http://localhost/api/v2/threads/thread-1', {
    method,
    body,
    headers: withMcpKey({ 'Content-Type': 'application/json', ...headers }),
    duplex: 'half',
  } as ConstructorParameters<typeof NextRequest>[1]);
}

let lines: unknown[][];
/** The lines but mcp-complete's own, which names the caller's key at `log` on every request. */
const bodyLines = () => lines.filter(([level]) => level !== 'log');
/** The value of `field` in each record written, in order. */
const recorded = (field: string) => bodyLines().map((line) => new RegExp(` ${field}=(\\S+)`).exec(String(line[1]))?.[1]);

beforeAll(async () => void (await installMcpKeyStub()));
afterAll(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetEnvCache();
});

beforeEach(() => {
  vi.clearAllMocks();
  resetReportFloor();
  lines = [];
  for (const level of LEVELS) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push([level, ...args]));
  }
  db.findThreadById.mockResolvedValue({ id: 'thread-1' });
  db.findMessagesByThread.mockResolvedValue([]);
});

// The marker is where the parser stops and the last bytes received.
const CUT = `{"role":"user","content":"é ${MARKER}`;
const BROKEN = `{"content":"x" ${MARKER}`;
const BODIES = [
  { name: 'empty', body: '', class: 'empty', position: null, startsWithBrace: false, endsWithBrace: false },
  { name: 'cut short', body: CUT, class: 'unexpected-end', position: CUT.length, startsWithBrace: true, endsWithBrace: false },
  // V8 quotes the body in this one's message.
  { name: 'not JSON', body: MARKER, class: 'bad-token', position: null, startsWithBrace: false, endsWithBrace: false },
  { name: 'broken inside', body: BROKEN, class: 'bad-token', position: 15, startsWithBrace: true, endsWithBrace: false },
  { name: 'broken inside and closed', body: `${BROKEN}}`, class: 'bad-token', position: 15, startsWithBrace: true, endsWithBrace: true },
];

it('writes one line, pinned in full', async () => {
  await PATCH(request('PATCH', '{"name" 1}', { 'Content-Length': '12', 'Content-Encoding': 'gzip' }), context);
  expect(bodyLines()).toEqual([
    [
      'warn',
      '[json-body] refused declared=12 received=10 arrived=fewer class=bad-token position=8 ' +
        'starts_brace=true ends_brace=true encoding=true type=json place=PATCH /api/v2/threads/[id]',
    ],
  ]);
});

describe.each(ROUTES)('$place', ({ place, method, handler, key }) => {
  it.each(BODIES)('answers 400 to a body that is $name and records its sizes and class', async ({ body, class: kind, position, startsWithBrace, endsWithBrace }) => {
    const response = await handler(request(method, body, { 'Content-Length': '40000' }), context);

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ [key]: 'The request body is not valid JSON.' });
    // Exactly this one line, at `warn`: no failure line, and no event.
    const text =
      `[json-body] refused declared=40000 received=${Buffer.byteLength(body)} arrived=fewer class=${kind} ` +
      `position=${position ?? 'none'} starts_brace=${startsWithBrace} ends_brace=${endsWithBrace} ` +
      `encoding=false type=json place=${place}`;
    expect(bodyLines()).toEqual([['warn', text]]);
    // What the console writes for it is one physical line.
    expect(format(...bodyLines()[0]!.slice(1))).toBe(text);
    expect(text).not.toMatch(/[\r\n]/);
    for (const piece of MARKER.split('-')) expect(JSON.stringify(lines)).not.toContain(piece);
    expect(sentry.captureException).not.toHaveBeenCalled();
    expect(sentry.captureMessage).not.toHaveBeenCalled();
    for (const write of [db.createMessage, db.updateThread, setPreferences, upsertFeedback]) {
      expect(write).not.toHaveBeenCalled();
    }
  });

  it('tells a body that arrived whole and is not JSON from one that lost bytes', async () => {
    for (const declared of ['6', '7', '5']) {
      await handler(request(method, '<html>', { 'Content-Length': declared }), context);
    }
    expect(recorded('arrived')).toEqual(['all', 'fewer', 'more']);
  });

  it('records no declared size when the header is missing or is not a number', async () => {
    await handler(request(method, '{'), context);
    await handler(request(method, '{', { 'Content-Length': MARKER }), context);
    expect(recorded('declared')).toEqual(['none', 'none']);
    expect(recorded('arrived')).toEqual(['undeclared', 'undeclared']);
  });

  it('records the kind of the content headers, never their text', async () => {
    const sent: Record<string, string>[] = [
      { 'Content-Type': 'Application/JSON; charset=utf-8' },
      { 'Content-Type': `multipart/form-data; boundary=${MARKER}`, 'Content-Encoding': MARKER },
      { 'Content-Type': `application/json; x=${MARKER}`, 'Content-Encoding': 'gzip' },
      { 'Content-Type': MARKER },
      { 'Content-Type': '' },
    ];
    for (const headers of sent) await handler(request(method, '{', headers), context);
    expect(recorded('type')).toEqual(['json', 'other', 'json', 'other', 'none']);
    expect(recorded('encoding')).toEqual(['false', 'true', 'true', 'false', 'false']);
    expect(format(...lines.map((line) => line[1]))).not.toMatch(/[\r\n]/);
    for (const piece of MARKER.split('-')) expect(JSON.stringify(lines)).not.toContain(piece);
  });

  it('still reports a body that could not be read at all', async () => {
    const lost = new ReadableStream({
      pull: (controller) => controller.error(Object.assign(new Error(MARKER), { code: 'ECONNRESET' })),
    });
    const response = await handler(request(method, lost), context);
    expect(response.status).toBe(500);
    expect(sentry.captureException).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(lines)).not.toContain(MARKER);
  });
});

it.each([2_000, 17_000, 40_000, 90_000])('a valid message of %i characters is stored whole and answered', async (size) => {
  const content = 'é'.repeat(size);
  const response = await POST(request('POST', `\uFEFF${JSON.stringify({ role: 'user', content })}`), context);
  expect(response.status).toBe(200);
  expect(await response.text()).toContain('an answer');
  expect(db.createMessage.mock.calls[0]![0]).toMatchObject({ role: 'user', content: [{ type: 'text', text: content }] });
  expect(lines).toEqual([]);
});

describe('stopPosition', () => {
  const positionOf = (text: string) => {
    try {
      JSON.parse(text);
    } catch (error) {
      return stopPosition(error);
    }
    return 'valid';
  };
  it('is the number V8 gives', () => {
    expect(positionOf('{"a" 1}')).toBe(5);
    expect(positionOf('{}x')).toBe(2);
  });
  it('is null when there is none, and a body cannot supply one', () => {
    expect(positionOf('{"a":')).toBeNull();
    expect(positionOf('x JSON at position 7')).toBeNull();
    expect(positionOf('x JSON at position 7 (line 1 column 8)')).toBeNull();
    expect(stopPosition(MARKER)).toBeNull();
  });
});

describe('invalidJsonClass', () => {
  const classOf = (text: string) => {
    try {
      JSON.parse(text);
    } catch (error) {
      return invalidJsonClass(text, error);
    }
    return 'valid';
  };

  it('calls every cut of a message unexpected-end, wherever it falls', () => {
    const whole = JSON.stringify({ role: 'user', content: 'a "quoted" line\nand é \u0001', n: [1, true, -2.5] });
    const classes = Array.from({ length: whole.length - 1 }, (_, i) => classOf(whole.slice(0, i + 1)));
    expect(new Set(classes)).toEqual(new Set(['unexpected-end']));
    expect(classOf(whole)).toBe('valid');
  });

  it.each([
    ['', 'empty'],
    [' \n', 'empty'],
    ['{"a":"x\ny"}', 'bad-control-character'],
    ['{"a":"\\q"}', 'bad-escape'],
    ['{"a":"\\uZZZZ"}', 'bad-escape'],
    ['{}{}', 'trailing-data'],
    ['<html>', 'bad-token'],
    ['{"a" 1}', 'bad-token'],
    ['[1 2]', 'bad-token'],
    ['undefined', 'bad-token'],
  ])('%j is %s', (text, expected) => expect(classOf(text)).toBe(expected));

  it('calls an unknown wording other', () => {
    expect(invalidJsonClass('x', new Error(MARKER))).toBe('other');
    expect(invalidJsonClass('x', MARKER)).toBe('other');
  });
});
