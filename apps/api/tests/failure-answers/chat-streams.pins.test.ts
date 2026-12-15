// Failure-answer pins (spec 479, phase 1): the two streamed chat routes, before
// the stream starts and inside it.
import { beforeEach, vi } from 'vitest';

vi.mock('@sentry/nextjs', async (importOriginal) => (await import('./sentry-spy')).sentryWithSpy(importOriginal));

// The engine is a stand-in for the pins of status, shape and text. The runs
// "through the engine" at the end of the file put the real one back, with a
// model that fails beneath it.
const engine = vi.hoisted(() => ({ real: (..._args: unknown[]): unknown => undefined }));
const runFacilitator = vi.fn();
vi.mock('@/lib/facilitator/agent', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/facilitator/agent')>();
  engine.real = real.runFacilitator as (...args: unknown[]) => unknown;
  return { ...real, runFacilitator: (...args: unknown[]) => runFacilitator(...args) };
});
const model = vi.fn();
vi.mock('@/lib/ai/gemini-client', () => ({ streamGemini: () => model(), callGemini: vi.fn() }));
vi.mock('@/lib/ai/inkling-client', () => ({
  isInklingConfigured: () => false,
  streamInkling: () => {
    throw new Error('test: Inkling is not configured here');
  },
}));

const requireUser = vi.fn();
vi.mock('@/lib/auth/require-user', () => ({ requireUser: (...args: unknown[]) => requireUser(...args) }));

const threads = { findThreadById: vi.fn(), createMessage: vi.fn(), findMessagesByThread: vi.fn() };
vi.mock('@/lib/db/threads', () => ({
  persistOrphanToolCalls: vi.fn(),
  findThreadById: (...args: unknown[]) => threads.findThreadById(...args),
  createMessage: (...args: unknown[]) => threads.createMessage(...args),
  findMessagesByThread: (...args: unknown[]) => threads.findMessagesByThread(...args),
  updateThread: vi.fn(),
  deleteThread: vi.fn(),
  getThreadWithMessages: vi.fn(),
}));
vi.mock('@/lib/ai/thread-naming', () => ({ maybeGenerateThreadName: vi.fn().mockResolvedValue(undefined) }));

import { POST as threadPost } from '../../src/app/api/v2/threads/[id]/route';
import { POST as chatPost } from '../../src/app/api/v2/threads/[id]/chat/route';
import { jsonRequest, pinGroup, plantedFailure, routeContext } from './harness';

const USER = { id: 'user-1', email: 'someone@example.com' };
const ID = 'thread-1';
const THREAD = { id: ID, userId: USER.id, name: null, source: 'web' };

// The engine's text is a failure text; the stand-in yields one of the engine's own.
const ENGINE_TEXT = 'This is taking longer than expected. Please try again.';
async function* engineError() {
  yield { type: 'error' as const, data: ENGINE_TEXT, failure: { error: plantedFailure() } };
}
async function* emptyDone() {
  yield { type: 'done' as const, data: '' };
}
// eslint-disable-next-line require-yield
async function* throwing(): AsyncGenerator<never> {
  throw plantedFailure();
}

const post = (route: 'thread' | 'chat') =>
  route === 'thread'
    ? threadPost(jsonRequest(`/api/v2/threads/${ID}`, 'POST', { content: 'a question' }), routeContext(ID))
    : chatPost(jsonRequest(`/api/v2/threads/${ID}/chat`, 'POST', { message: 'a question' }), routeContext(ID));

beforeEach(() => {
  vi.clearAllMocks();
  requireUser.mockResolvedValue({ user: USER });
  threads.findThreadById.mockResolvedValue(THREAD);
  threads.createMessage.mockResolvedValue({ id: 'message-1' });
  threads.findMessagesByThread.mockResolvedValue([
    { role: 'user', content: [{ type: 'text', text: 'a question' }], rawPayload: null },
  ]);
});

function withFacilitator(stream: () => AsyncGenerator<unknown>, route: 'thread' | 'chat') {
  runFacilitator.mockImplementation(stream);
  return post(route);
}

// The model beneath the real engine: failing before any text, and after some.
// eslint-disable-next-line require-yield
async function* modelFailsAtOnce(): AsyncGenerator<never> {
  throw plantedFailure();
}
async function* modelFailsMidStream() {
  yield { type: 'text' as const, data: 'The first words of an answer. ' };
  throw plantedFailure();
}

function throughEngine(script: () => AsyncGenerator<unknown>, route: 'thread' | 'chat') {
  runFacilitator.mockImplementation(engine.real);
  model.mockImplementation(script);
  return post(route);
}

pinGroup('chat-streams', {
  'thread-post-500': () => {
    requireUser.mockRejectedValue(plantedFailure());
    return post('thread');
  },
  'thread-post-stream-engine': () => withFacilitator(engineError, 'thread'),
  'thread-post-stream-empty': () => withFacilitator(emptyDone, 'thread'),
  'thread-post-stream-throw': () => withFacilitator(throwing, 'thread'),
  'chat-post-500': () => {
    requireUser.mockRejectedValue(plantedFailure());
    return post('chat');
  },
  'chat-post-stream-engine': () => withFacilitator(engineError, 'chat'),
  'chat-post-stream-empty': () => withFacilitator(emptyDone, 'chat'),
  'chat-post-stream-throw': () => withFacilitator(throwing, 'chat'),
}, {
  'the thread route, the model failing at once': {
    as: 'thread-post-stream-engine',
    run: () => throughEngine(modelFailsAtOnce, 'thread'),
  },
  'the thread route, the model failing mid-stream': {
    as: 'thread-post-stream-engine',
    run: () => throughEngine(modelFailsMidStream, 'thread'),
  },
  'the chat route, the model failing at once': {
    as: 'chat-post-stream-engine',
    run: () => throughEngine(modelFailsAtOnce, 'chat'),
  },
  'the chat route, the model failing mid-stream': {
    as: 'chat-post-stream-engine',
    run: () => throughEngine(modelFailsMidStream, 'chat'),
  },
});
