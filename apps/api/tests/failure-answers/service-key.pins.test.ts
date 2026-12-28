// Failure-answer pins (spec 479, phase 1): the two routes that take a service
// key, `/v1/chat/completions` and `/v2/mcp-complete`.
import { beforeEach, vi } from 'vitest';

vi.mock('@sentry/nextjs', async (importOriginal) => (await import('./sentry-spy')).sentryWithSpy(importOriginal));

const checkApiKey = vi.fn();
vi.mock('@/lib/auth-service/api-key-gate', () => ({
  checkApiKey: (...args: unknown[]) => checkApiKey(...args),
}));
vi.mock('@/lib/auth-service/keyed-route', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth-service/keyed-route')>()),
  keyAttribution: () => 'pin-client',
}));

const verifyServiceKey = vi.fn();
vi.mock('@/lib/auth-service/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth-service/client')>()),
  verifyServiceKey: (...args: unknown[]) => verifyServiceKey(...args),
}));

const isInklingConfigured = vi.fn();
vi.mock('@/lib/ai/inkling-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/ai/inkling-client')>()),
  isInklingConfigured: () => isInklingConfigured(),
  streamInkling: () => {
    throw new Error('test: Inkling is not reached here');
  },
}));

const isMistralConfigured = vi.fn();
vi.mock('@/lib/ai/mistral-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/ai/mistral-client')>()),
  isMistralConfigured: () => isMistralConfigured(),
  streamMistral: () => {
    throw new Error('test: Mistral is not reached here');
  },
}));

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

const createThread = vi.fn();
vi.mock('@/lib/db/threads', () => ({
  createThread: (...args: unknown[]) => createThread(...args),
  createMessage: vi.fn().mockResolvedValue({ id: 'message-1' }),
  persistOrphanToolCalls: vi.fn(),
}));
vi.mock('@/lib/db/index', () => ({
  db: { transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn({}) },
}));
vi.mock('@/lib/db/users', () => ({ getOrCreateSystemUser: vi.fn().mockResolvedValue({ id: 'system-user-1' }) }));
vi.mock('@/lib/db/client-owners', () => ({ clientOwnerId: vi.fn().mockResolvedValue('owner-1') }));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: () => ({ allowed: true, retryAfter: 0 }),
  getClientIp: () => '127.0.0.1',
}));

import { AuthServiceUnavailableError } from '@/lib/auth-service/client';
import { POST as completions } from '../../src/app/api/v1/chat/completions/route';
import { GET as mcpGet, POST as mcpPost } from '../../src/app/api/v2/mcp-complete/route';
import { jsonRequest, pinGroup, plantedFailure } from './harness';

const KEY = { authorization: 'Bearer pin-service-key' };
const QUESTION = { messages: [{ role: 'user', content: 'a question' }] };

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

beforeEach(() => {
  vi.clearAllMocks();
  checkApiKey.mockResolvedValue({ verdict: 'valid', key: { clientId: 'pin-client', keyId: 'pin-key' } });
  verifyServiceKey.mockResolvedValue({ valid: true, clientId: 'pin-client', keyId: 'pin-key' });
  isInklingConfigured.mockReturnValue(true);
  isMistralConfigured.mockReturnValue(true);
  createThread.mockResolvedValue({ id: 'thread-1' });
});

const postCompletions = (body: unknown = QUESTION) => completions(jsonRequest('/api/v1/chat/completions', 'POST', body, KEY));
const postMcp = () => mcpPost(jsonRequest('/api/v2/mcp-complete', 'POST', QUESTION, KEY));
const getMcp = () => mcpGet(jsonRequest('/api/v2/mcp-complete?q=a%20question', 'GET', undefined, KEY));

// The model beneath the real engine: failing before any text, and after some.
// eslint-disable-next-line require-yield
async function* modelFailsAtOnce(): AsyncGenerator<never> {
  throw plantedFailure();
}
async function* modelFailsMidStream() {
  yield { type: 'text' as const, data: 'The first words of an answer. ' };
  throw plantedFailure();
}

function throughEngine(script: () => AsyncGenerator<unknown>, ask: () => Promise<Response>) {
  runFacilitator.mockImplementation(engine.real);
  model.mockImplementation(script);
  isInklingConfigured.mockReturnValue(false);
  return ask();
}

pinGroup('service-key', {
  'completions-503-key': () => {
    checkApiKey.mockResolvedValue({ verdict: 'unverified', failure: { condition: 'KeyVerifyUnavailable' } });
    return postCompletions();
  },
  'completions-503-model': () => {
    isInklingConfigured.mockReturnValue(false);
    return postCompletions({ ...QUESTION, model: 'ansari-facilitator-inkling' });
  },
  'completions-503-mistral': () => {
    isMistralConfigured.mockReturnValue(false);
    return postCompletions({ ...QUESTION, model: 'ansari-facilitator-mistral' });
  },
  'completions-500-engine': () => {
    runFacilitator.mockImplementation(engineError);
    return postCompletions();
  },
  'completions-500-throw': () => {
    runFacilitator.mockImplementation(throwing);
    return postCompletions();
  },
  'mcp-post-503-key': () => {
    verifyServiceKey.mockRejectedValue(new AuthServiceUnavailableError(503));
    return postMcp();
  },
  'mcp-post-502-empty': () => {
    runFacilitator.mockImplementation(emptyDone);
    return postMcp();
  },
  'mcp-post-500-engine': () => {
    runFacilitator.mockImplementation(engineError);
    return postMcp();
  },
  'mcp-post-500': () => {
    createThread.mockRejectedValue(plantedFailure());
    return postMcp();
  },
  'mcp-get-500': () => {
    createThread.mockRejectedValue(plantedFailure());
    return getMcp();
  },
}, {
  'completions, the model failing at once': {
    as: 'completions-500-engine',
    run: () => throughEngine(modelFailsAtOnce, postCompletions),
  },
  'completions, the model failing mid-stream': {
    as: 'completions-500-engine',
    run: () => throughEngine(modelFailsMidStream, postCompletions),
  },
  'mcp-complete POST, the model failing at once': {
    as: 'mcp-post-500-engine',
    run: () => throughEngine(modelFailsAtOnce, postMcp),
  },
  'mcp-complete POST, the model failing mid-stream': {
    as: 'mcp-post-500-engine',
    run: () => throughEngine(modelFailsMidStream, postMcp),
  },
  'mcp-complete GET, the model failing at once': {
    as: 'mcp-get-500',
    run: () => throughEngine(modelFailsAtOnce, getMcp),
  },
  'mcp-complete GET, the model failing mid-stream': {
    as: 'mcp-get-500',
    run: () => throughEngine(modelFailsMidStream, getMcp),
  },
});
