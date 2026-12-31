import { describe, expect, it } from 'vitest';

import { afterSettled } from '@/lib/composer-restore';

const question = 'What is zakat?';

/** A question asked outside the field: a suggestion, or "Try again" (#484). */
describe('the composer after a question asked outside it', () => {
  it.each([
    ['an empty field', '', question],
    ['a field of spaces', '  ', question],
    ['something typed', 'my words', `${question}\nmy words`],
    ['the question itself', question, question],
    ['the question put back before', `${question}\nmy words`, `${question}\nmy words`],
    ['words that only begin as it does', `${question} And gold?`, `${question}\n${question} And gold?`],
  ])('not sent, with %s: nothing typed is lost, and it is there once', (_label, text, after) => {
    expect(afterSettled(text, { question, sent: false })).toBe(after);
  });

  it.each([
    ['the question itself', question, ''],
    ['something else', 'my words', 'my words'],
    ['more than the question', `${question}\nmy words`, `${question}\nmy words`],
  ])('sent, with %s in the field', (_label, text, after) => {
    expect(afterSettled(text, { question, sent: true })).toBe(after);
  });
});
