// Failure-answer pins (spec 479, phase 1): the non-streaming answer route.
import { beforeEach, vi } from 'vitest';

vi.mock('@sentry/nextjs', async (importOriginal) => (await import('./sentry-spy')).sentryWithSpy(importOriginal));

const runFacilitator = vi.fn();
vi.mock('@/lib/facilitator/agent', () => ({ runFacilitator: (...args: unknown[]) => runFacilitator(...args) }));

const requireUser = vi.fn();
vi.mock('@/lib/auth/require-user', () => ({ requireUser: (...args: unknown[]) => requireUser(...args) }));

vi.mock('@/lib/db/threads', () => ({
  getOrCreateThreadWithUserMessage: vi.fn().mockResolvedValue({
    thread: { id: 'thread-1' },
    message: { id: 'message-1' },
    history: [{ role: 'user', content: [{ type: 'text', text: 'a question' }] }],
  }),
  createMessageIfThreadExists: vi.fn(),
  persistOrphanToolCalls: vi.fn(),
}));
vi.mock('@/lib/facilitator/history-limit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/facilitator/history-limit')>()),
  assessHistory: () => ({ verdict: 'ok', estimatedTokens: 1 }),
  incomingMessageTooLong: () => false,
}));
vi.mock('@/lib/attribution', () => ({ getClientId: () => 'pin-client' }));

import { POST as chatComplete } from '../../src/app/api/v2/chat/complete/route';
import { jsonRequest, pinGroup, plantedFailure } from './harness';

const post = () => chatComplete(jsonRequest('/api/v2/chat/complete', 'POST', { message: 'a question' }));

const done = (finalText: string) =>
  async function* () {
    yield { type: 'done' as const, data: '', finalText, provenance: { provider: 'gemini', modelId: 'pin-model' } };
  };
async function* engineError() {
  yield { type: 'error' as const, data: 'the engine said so', failure: { error: plantedFailure() } };
}
async function* textOnly() {
  yield { type: 'text' as const, data: 'some text' };
}
// eslint-disable-next-line require-yield
async function* throwing(): AsyncGenerator<never> {
  throw plantedFailure();
}

beforeEach(() => {
  vi.clearAllMocks();
  requireUser.mockResolvedValue({ user: { id: 'user-1' } });
});

function withFacilitator(stream: () => AsyncGenerator<unknown>) {
  runFacilitator.mockImplementation(stream);
  return post();
}

pinGroup('chat-complete', {
  'chat-complete-500': () => {
    requireUser.mockRejectedValue(plantedFailure());
    return post();
  },
  'chat-complete-500-empty': () => withFacilitator(done('')),
  'chat-complete-500-parse': () => withFacilitator(done('{"messages": [')),
  'chat-complete-500-format': () => withFacilitator(done('{"unexpected": true}')),
  'chat-complete-500-engine': () => withFacilitator(engineError),
  'chat-complete-500-throw': () => withFacilitator(throwing),
  'chat-complete-500-ended': () => withFacilitator(textOnly),
});
