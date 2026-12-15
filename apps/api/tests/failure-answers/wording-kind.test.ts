// The text of a failure answer does not follow the failure (#479, #489).
//
// For every listed answer this is held where the answer is made: each pin
// file runs its answers through `pinGroup` (harness.ts), which runs every one
// with two failures that differ in type, message, cause, code and properties
// and requires the same text both times ("the text is the same whatever
// failed"). This file holds what those runs stand on: that every pin file
// goes through `pinGroup`, and that the real engine, beneath the routes that
// run it, answers two different model failures with one wording.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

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

import { PROMPT_TOO_LARGE_MESSAGE, runFacilitator, userFacingModelError, type Message } from '@/lib/facilitator/agent';
import { FAILURE_TEXTS } from '@/lib/report/failure-texts';
import { ANSWERS, type Group } from './answers';

const QUESTION: Message[] = [{ role: 'user', content: [{ type: 'text', text: 'a question' }] }];

/** Two failures with nothing in common: type, message, cause, code, properties. */
const driverFailure = () =>
  Object.assign(new Error('Failed query: select 1', { cause: new Error('connection terminated') }), {
    code: '57P01',
    detail: 'a detail',
  });
const networkFailure = () => Object.assign(new TypeError('socket hang up'), { code: 'ECONNRESET' });

/** The engine's `error` event for a model that fails with `failure`, at once or after some text. */
async function engineErrorText(failure: () => unknown, after: 'at once' | 'mid-stream'): Promise<unknown> {
  h.model = async function* () {
    if (after === 'mid-stream') yield { type: 'text', data: 'The first words of an answer. ' };
    throw failure();
  };
  const errors: { data: unknown }[] = [];
  for await (const event of runFacilitator(QUESTION)) {
    if (event.type === 'error') errors.push(event);
  }
  expect(errors).toHaveLength(1);
  return errors[0].data;
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});

describe('every listed answer is run with two different failures', () => {
  const directory = __dirname;
  const pinFiles = readdirSync(directory).filter(
    (name) => name.endsWith('.pins.test.ts') && name !== 'inventory.pins.test.ts'
  );
  const groupOf = (name: string) => /pinGroup\(\s*'([^']+)'/.exec(readFileSync(path.join(directory, name), 'utf8'))?.[1];

  it('each pin file hands its answers to pinGroup, one group each, and the groups cover the list', () => {
    const groups = pinFiles.map(groupOf);
    expect(groups.every((group) => typeof group === 'string')).toBe(true);
    expect(new Set(groups).size).toBe(pinFiles.length);
    const listed = new Set<Group>(ANSWERS.map((answer) => answer.group));
    expect([...groups].sort()).toEqual([...listed].sort());
    expect(ANSWERS.length).toBeGreaterThanOrEqual(58);
  });

  it('pinGroup runs each answer with both kinds and compares the two texts with the listed one', () => {
    const harness = readFileSync(path.join(directory, 'harness.ts'), 'utf8');
    expect(harness).toContain("const first = await receivedWith('driver', runners[answer.id]);");
    expect(harness).toContain("const second = await receivedWith('network', runners[answer.id]);");
    expect(harness).toContain('expect([first.text, second.text]).toEqual([answer.text, answer.text]);');
  });
});

describe('the engine answers a model failure with one wording, whatever failed', () => {
  it.each(['at once', 'mid-stream'] as const)('the model failing %s: the default text both times', async (after) => {
    const first = await engineErrorText(driverFailure, after);
    const second = await engineErrorText(networkFailure, after);
    expect([first, second]).toEqual([FAILURE_TEXTS.default, FAILURE_TEXTS.default]);
  });

  it('a value thrown that is no error is answered the same', async () => {
    expect(await engineErrorText(() => 'a string was thrown', 'at once')).toBe(FAILURE_TEXTS.default);
    expect(await engineErrorText(() => ({ message: 'an object was thrown' }), 'at once')).toBe(FAILURE_TEXTS.default);
  });

  it('userFacingModelError: the default for any error, the plain words for a prompt too large', () => {
    expect(userFacingModelError(driverFailure())).toBe(FAILURE_TEXTS.default);
    expect(userFacingModelError(networkFailure())).toBe(FAILURE_TEXTS.default);
    expect(userFacingModelError(undefined)).toBe(FAILURE_TEXTS.default);
    // Each provider's own wording of the one condition (issue #400): one text for both.
    const tooLarge = [
      new Error('The input token count (1200000) exceeds the maximum number of tokens allowed (1048576).'),
      new Error("[inkling] provider error in stream: the request exceeds the model's context window"),
    ];
    expect(tooLarge.map(userFacingModelError)).toEqual([PROMPT_TOO_LARGE_MESSAGE, PROMPT_TOO_LARGE_MESSAGE]);
    expect(PROMPT_TOO_LARGE_MESSAGE).toBe(FAILURE_TEXTS.conversationTooLong);
  });
});
