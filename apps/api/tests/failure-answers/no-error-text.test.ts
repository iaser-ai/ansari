// No text of a failure reaches a client (#479, #489).
//
// For every listed answer this is held where the answer is made: `pinGroup`
// (harness.ts) runs each one with failures whose message, cause and properties
// carry markers, in the handler and, for the routes that run the engine,
// through the real engine with the model failing at once and mid-stream. No
// marker may be in any body, `error` event or appended text, and each text
// must be an entry of the table.
//
// This file holds the table itself (every wording, byte for byte; no two
// entries alike), the list's side of it (every listed text is an entry), and
// the engine on its own: no event it yields carries anything of the failure.
// Markers are assembled at run time, so no source line holds one whole.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  model: (): AsyncGenerator<unknown> => {
    throw new Error('test: no model script');
  },
}));

vi.mock('@sentry/nextjs', async (importOriginal) => (await import('./sentry-spy')).sentryWithSpy(importOriginal));
vi.mock('@/lib/ai/gemini-client', () => ({ streamGemini: () => h.model(), callGemini: vi.fn() }));
vi.mock('@/lib/ai/inkling-client', () => ({
  isInklingConfigured: () => false,
  streamInkling: () => {
    throw new Error('test: Inkling is not configured here');
  },
}));

import { runFacilitator, type Message } from '@/lib/facilitator/agent';
import { failureAnswer } from '@/lib/report/answers';
import { FAILURE_TEXTS, isFailureText, type FailureText } from '@/lib/report/failure-texts';
import { PLACES } from '@/lib/report/places';
import { ANSWERS, TEXT_OF } from './answers';

const marker = (where: string) => ['planted', 'marker', where].join('-');
const MARKERS = ['message', 'cause', 'detail'].map(marker);

/** A driver-shaped failure: markers in its message, its cause and its own properties. */
function failure(): Error {
  const err = new Error(`Failed query: select 1\nparams: ${MARKERS[0]}`, { cause: new Error(`cause ${MARKERS[1]}`) });
  return Object.assign(err, { code: '57P01', detail: `detail ${MARKERS[2]}` });
}

const QUESTION: Message[] = [{ role: 'user', content: [{ type: 'text', text: 'a question' }] }];

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});

describe('the failure texts table', () => {
  it('holds these wordings, byte for byte, and no other', () => {
    expect(FAILURE_TEXTS).toEqual({
      default: 'Something went wrong. Please try again.',
      authUnavailable: 'Authentication service unavailable',
      authUnavailableSentence: 'Authentication service unavailable.',
      login: 'Login failed',
      logout: 'Logout failed',
      registration: 'Registration failed',
      tokenRefresh: 'Token refresh failed',
      passwordReset: 'Password reset failed',
      getUserInfo: 'Failed to get user info',
      deleteAccount: 'Failed to delete account',
      listThreads: 'Failed to list threads',
      createThread: 'Failed to create thread',
      getThread: 'Failed to get thread',
      updateThread: 'Failed to update thread',
      deleteThread: 'Failed to delete thread',
      renameThread: 'Failed to rename thread',
      getThreadDocuments: 'Failed to get thread documents',
      createShareLink: 'Failed to create share link',
      getSharedContent: 'Failed to get shared content',
      getSharedDocuments: 'Failed to get shared documents',
      getPreferences: 'Failed to get preferences',
      updatePreferences: 'Failed to update preferences',
      getTermsAcceptance: 'Failed to get terms acceptance',
      recordTermsAcceptance: 'Failed to record terms acceptance',
      submitFeedback: 'Failed to submit feedback',
      internalServerError: 'Internal server error',
      processChatMessage: 'Failed to process chat message',
      parseModelResponse: 'Failed to parse AI model response',
      invalidModelResponse: 'Invalid response format from AI model',
      unexpectedEndOfStream: 'Unexpected end of stream',
      emptyAnswerRetry: 'The model returned an empty answer. Please retry.',
      modelNotConfigured:
        "Model 'ansari-facilitator-inkling' is not configured on this server (INKLING_API_KEY/TINKER_API_KEY unset).",
      mistralNotConfigured:
        "Model 'ansari-facilitator-mistral' is not configured on this server (MISTRAL_API_KEY unset).",
      emptyAnswer: 'The model returned an empty answer. Please try again.',
      safetyBlocked: 'The response was blocked by the provider. Please rephrase your question and try again.',
      takingTooLong: 'This is taking longer than expected. Please try again.',
      conversationTooLong:
        'Ansari could not answer because this conversation is too long. Please try again, or start a new conversation.',
      noUserMessage: 'No user message to process',
      maxIterations: 'Maximum iterations reached',
    });
  });

  it('has no two entries alike, and cannot be changed at run time', () => {
    const wordings = Object.values(FAILURE_TEXTS);
    expect(new Set(wordings).size).toBe(wordings.length);
    expect(wordings.every((wording) => wording.trim() === wording && wording.length > 0)).toBe(true);
    expect(Object.isFrozen(FAILURE_TEXTS)).toBe(true);
  });

  it('isFailureText: an entry, and nothing else', () => {
    for (const wording of Object.values(FAILURE_TEXTS)) expect(isFailureText(wording)).toBe(true);
    for (const other of ['', 'Login failed.', ' Login failed', failure().message, undefined, null, 7, {}]) {
      expect(isFailureText(other)).toBe(false);
    }
    // A name of an entry, or of the object's own machinery, is not a wording.
    for (const name of ['default', 'login', 'toString', 'constructor', '__proto__']) {
      expect(isFailureText(name)).toBe(false);
    }
  });
});

describe('the list of failure answers', () => {
  it('names a text for every answer, and for no answer that is not listed', () => {
    expect(Object.keys(TEXT_OF).sort()).toEqual(ANSWERS.map((answer) => answer.id).sort());
  });

  it('every listed text is an entry of the table; only the textless shape has none', () => {
    for (const answer of ANSWERS) {
      if (answer.shape === 'status-only') expect({ id: answer.id, text: answer.text }).toEqual({ id: answer.id, text: null });
      else expect({ id: answer.id, entry: isFailureText(answer.text) }).toEqual({ id: answer.id, entry: true });
    }
  });

  it('every entry the routes and helpers use is pinned by an answer or is the engine\'s own', () => {
    const pinned = new Set(ANSWERS.map((answer) => answer.text));
    // Yielded by the engine only, in conditions the pins' stand-in engine does not make.
    const engineOnly: FailureText[] = [
      FAILURE_TEXTS.safetyBlocked,
      FAILURE_TEXTS.conversationTooLong,
      FAILURE_TEXTS.noUserMessage,
      FAILURE_TEXTS.maxIterations,
    ];
    for (const wording of Object.values(FAILURE_TEXTS)) {
      expect({ wording, used: pinned.has(wording) !== engineOnly.includes(wording) }).toEqual({ wording, used: true });
    }
  });
});

describe('the helper', () => {
  const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

  it('given an error\'s own text by untyped code, answers with the default in every shape', async () => {
    const own = failure().message as FailureText;
    const sent = [
      await failureAnswer(PLACES.usersMeGet, { error: failure() }, { shape: 'detail', status: 500 }, own).text(),
      await failureAnswer(PLACES.usersMeDelete, { error: failure() }, { shape: 'error-string', status: 500 }, own).text(),
      await failureAnswer(
        PLACES.appCheckPost,
        { error: failure() },
        { shape: 'openai-error', status: 500, type: 'server_error', code: 'failed' },
        own
      ).text(),
      decode(failureAnswer(PLACES.adminStatsGet, { error: failure() }, { shape: 'sse-error-event' }, own)),
      decode(failureAnswer(PLACES.usersLoginPost, { error: failure() }, { shape: 'appended-text' }, own)),
    ];
    for (const body of sent) {
      expect(body).toContain(FAILURE_TEXTS.default);
      for (const planted of [...MARKERS, 'Failed query', '57P01']) expect(body).not.toContain(planted);
    }
  });
});

describe('the engine yields nothing of a model failure', () => {
  it.each(['at once', 'mid-stream'] as const)('the model failing %s', async (after) => {
    h.model = async function* () {
      if (after === 'mid-stream') yield { type: 'text', data: 'The first words of an answer. ' };
      throw failure();
    };

    const events: { type: string; data?: unknown }[] = [];
    for await (const event of runFacilitator(QUESTION)) events.push(event);

    const errors = events.filter((event) => event.type === 'error');
    expect(errors).toHaveLength(1);
    expect(isFailureText(errors[0].data)).toBe(true);
    // Every event but the `failure` field, which is the caught error itself, for the route to report.
    const sent = JSON.stringify(events.map(({ type, data }) => ({ type, data })));
    for (const planted of [...MARKERS, 'Failed query', '57P01']) expect(sent).not.toContain(planted);
  });
});
