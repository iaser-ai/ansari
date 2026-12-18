import { describe, expect, it } from 'vitest';

import { answerBusy } from './busy';

/**
 * When the language selector counts an answer as being written (#499,
 * stage 2 re-run finding c): not only while the request is in flight, but
 * until its text is all on the page.
 */
describe('answerBusy', () => {
  it('is busy while the request is in flight, before any text', () => {
    expect(answerBusy(true, '', '')).toBe(true);
  });

  it('stays busy after the request settles while the reveal is still writing the rest out', () => {
    expect(answerBusy(false, 'The full answer, all arrived.', 'The full ans')).toBe(true);
  });

  it('is idle once the whole answer is on the page', () => {
    const text = 'The full answer, all arrived.';
    expect(answerBusy(false, text, text)).toBe(false);
  });

  it('is idle with nothing sent and nothing shown', () => {
    expect(answerBusy(false, '', '')).toBe(false);
  });
});
