// The engine's `error` event carries what failed, for the route that answers
// to report (#479). That field is internal: this file plants a marker in it and
// searches every byte each consuming route sends. It also holds the run-time
// tolerance: an event built without the field (a fixture, which nothing
// typechecks) is reported as a named condition.
// The marker is assembled at run time, so no source line holds it whole.
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@sentry/nextjs', async (importOriginal) =>
  (await import('../failure-answers/sentry-spy')).sentryWithSpy(importOriginal)
);

vi.mock('@/lib/auth-service/api-key-gate', () => ({
  checkApiKey: () => Promise.resolve({ verdict: 'valid', key: { clientId: 'engine-client', keyId: 'engine-key' } }),
  apiKeyClient: () => 'engine-client',
}));
vi.mock('@/lib/auth-service/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth-service/client')>()),
  verifyServiceKey: () => Promise.resolve({ valid: true, clientId: 'engine-client', keyId: 'engine-key' }),
}));
vi.mock('@/lib/auth/require-user', () => ({
  requireUser: () => Promise.resolve({ user: { id: 'user-1', email: 'someone@example.com' } }),
}));

const runFacilitator = vi.fn();
vi.mock('@/lib/facilitator/agent', () => ({ runFacilitator: (...args: unknown[]) => runFacilitator(...args) }));
vi.mock('@/lib/facilitator/history-limit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/facilitator/history-limit')>()),
  assessHistory: () => ({ verdict: 'ok', estimatedTokens: 1 }),
  incomingMessageTooLong: () => false,
}));

const HISTORY = [{ role: 'user', content: [{ type: 'text', text: 'a question' }], rawPayload: null }];
vi.mock('@/lib/db/threads', () => ({
  createThread: () => Promise.resolve({ id: 'thread-1' }),
  createMessage: () => Promise.resolve({ id: 'message-1' }),
  createMessageIfThreadExists: () => Promise.resolve({ id: 'message-1' }),
  persistOrphanToolCalls: () => Promise.resolve(),
  getOrCreateThreadWithUserMessage: () =>
    Promise.resolve({ thread: { id: 'thread-1' }, message: { id: 'message-1' }, history: HISTORY }),
  findThreadById: () => Promise.resolve({ id: 'thread-1', userId: 'user-1', name: 'named', source: 'web' }),
  findMessagesByThread: () => Promise.resolve(HISTORY),
  updateThread: vi.fn(),
  deleteThread: vi.fn(),
  getThreadWithMessages: vi.fn(),
}));
vi.mock('@/lib/db/index', () => ({
  db: { transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn({}) },
}));
vi.mock('@/lib/db/users', () => ({ getOrCreateSystemUser: () => Promise.resolve({ id: 'system-user-1' }) }));
vi.mock('@/lib/db/client-owners', () => ({ clientOwnerId: () => Promise.resolve('owner-1') }));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: () => ({ allowed: true, retryAfter: 0 }),
  getClientIp: () => '127.0.0.1',
}));
vi.mock('@/lib/attribution', () => ({ CLIENT_HEADER: 'x-ansari-client', getClientId: () => 'engine-client' }));
vi.mock('@/lib/ai/thread-naming', () => ({ maybeGenerateThreadName: () => Promise.resolve() }));

import { NextRequest } from 'next/server';

import { resetReportFloor } from '@/lib/report';
import { PLACES } from '@/lib/report/places';
import { POST as completions } from '../../src/app/api/v1/chat/completions/route';
import { POST as chatComplete } from '../../src/app/api/v2/chat/complete/route';
import { GET as mcpGet, POST as mcpPost } from '../../src/app/api/v2/mcp-complete/route';
import { POST as threadPost } from '../../src/app/api/v2/threads/[id]/route';
import { POST as chatPost } from '../../src/app/api/v2/threads/[id]/chat/route';
import { captureException, reportedPlaces } from '../failure-answers/sentry-spy';

const MARKER = ['planted', 'marker', 'text'].join('-');
const CONDITION = ['Planted', 'Condition', 'Name'].join('');
// The engine's text is a failure text; any other string would be answered with the default.
const TEXT_FOR_THE_USER = 'This is taking longer than expected. Please try again.';

const request = (url: string, method: string, body?: unknown) =>
  new NextRequest(`http://localhost${url}`, {
    method,
    headers: { 'Content-Type': 'application/json', authorization: 'Bearer engine-key' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const context = { params: Promise.resolve({ id: 'thread-1' }) };
const QUESTION = { messages: [{ role: 'user', content: 'a question' }] };

/** Every route that consumes the engine's stream, with the place it reports an engine failure at. */
const CONSUMERS: [string, string, () => Promise<Response>][] = [
  ['POST /v1/chat/completions', PLACES.chatCompletionsPost, () => completions(request('/api/v1/chat/completions', 'POST', QUESTION))],
  ['POST /v2/mcp-complete', PLACES.mcpCompletePost, () => mcpPost(request('/api/v2/mcp-complete', 'POST', QUESTION))],
  ['GET /v2/mcp-complete', PLACES.mcpCompleteGet, () => mcpGet(request('/api/v2/mcp-complete?q=a%20question', 'GET'))],
  ['POST /v2/chat/complete', PLACES.chatCompletePost, () => chatComplete(request('/api/v2/chat/complete', 'POST', { message: 'a question' }))],
  ['POST /v2/threads/[id]', PLACES.threadPost, () => threadPost(request('/api/v2/threads/thread-1', 'POST', { content: 'a question' }), context)],
  ['POST /v2/threads/[id]/chat', PLACES.threadChatPost, () => chatPost(request('/api/v2/threads/thread-1/chat', 'POST', { message: 'a question' }), context)],
];

/** Everything a client receives: the status line's code, every header, every byte of the body. */
async function everythingSent(response: Response): Promise<string> {
  const body = Buffer.from(await response.arrayBuffer()).toString('utf8');
  return JSON.stringify([response.status, [...response.headers.entries()], body]);
}

function engineFails(failure?: unknown) {
  runFacilitator.mockImplementation(async function* () {
    yield { type: 'text', data: 'part of an answer' };
    yield failure === undefined
      ? { type: 'error', data: TEXT_FOR_THE_USER }
      : { type: 'error', data: TEXT_FOR_THE_USER, failure };
  });
}

let lines: unknown[][];

beforeEach(() => {
  vi.clearAllMocks();
  // Every test starts with the reporter's windows closed, so an event count is this test's own.
  resetReportFloor();
  lines = [];
  for (const level of ['error', 'warn', 'info', 'log'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push([level, ...args]));
  }
});

describe.each(CONSUMERS)('%s', (_route, place, run) => {
  it('an error in the event is reported once at the route, and no byte of it is sent', async () => {
    const error = Object.assign(new Error(`message ${MARKER}`, { cause: new Error(`cause ${MARKER}`) }), {
      code: 'ENGINE_DOWN',
      detail: `detail ${MARKER}`,
    });
    engineFails({ error });

    const sent = await everythingSent(await run());

    expect(sent).toContain(TEXT_FOR_THE_USER);
    expect(sent).not.toContain(MARKER);
    expect(sent).not.toContain('ENGINE_DOWN');
    expect(sent).not.toContain('failure');
    expect(reportedPlaces()).toEqual([place]);
    expect((captureException.mock.calls[0][0] as Error).message).toBe(`${place} (code ENGINE_DOWN)`);
    const errorLines = lines.filter(([level]) => level === 'error');
    expect(errorLines).toHaveLength(1);
    expect(errorLines[0][2]).toEqual({ name: 'Error', code: 'ENGINE_DOWN' });
    expect(JSON.stringify([captureException.mock.calls, lines])).not.toContain(MARKER);
  });

  it('a named condition in the event is the event\'s type, and is not sent to the client', async () => {
    engineFails({ condition: CONDITION });

    const sent = await everythingSent(await run());

    expect(sent).toContain(TEXT_FOR_THE_USER);
    expect(sent).not.toContain(CONDITION);
    expect(reportedPlaces()).toEqual([place]);
    expect((captureException.mock.calls[0][0] as Error).name).toBe(CONDITION);
  });

  it('an event built without the field is still reported, as FacilitatorErrorWithoutCause', async () => {
    engineFails();

    const sent = await everythingSent(await run());

    expect(sent).toContain(TEXT_FOR_THE_USER);
    expect(sent).not.toContain('FacilitatorErrorWithoutCause');
    expect(reportedPlaces()).toEqual([place]);
    expect((captureException.mock.calls[0][0] as Error).name).toBe('FacilitatorErrorWithoutCause');
    expect(lines.filter(([level]) => level === 'error')).toHaveLength(1);
  });
});
