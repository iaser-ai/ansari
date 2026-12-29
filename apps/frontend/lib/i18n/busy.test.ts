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

describe('the Mac run at fec0983f: restart allowed with 1200 of 1209 characters (#509, finding 7)', () => {
  const streamed = 'x'.repeat(1209);

  it('all but the last few characters revealed, the request settled: still busy', () => {
    expect(answerBusy(false, streamed, streamed.slice(0, 1200))).toBe(true);
    expect(answerBusy(false, streamed, streamed.slice(0, 1208))).toBe(true);
  });

  it('the streamed text all revealed: idle, though the persisted answer is longer by its citation markers', async () => {
    // The stream is shown with its [N] markers stripped (no documents yet);
    // the persisted answer brings the resolved ones back as chips at the
    // hand-off. So an answer whose streamed text is all on the page can
    // grow by a few characters afterwards, and the switch is not cutting it.
    const { stripStreamingCitations } = await import('@/lib/citations');
    const raw = 'Patience is praised [1]. Gratitude too [2]. And prayer [3].';
    const shown = stripStreamingCitations(raw);
    expect(shown).not.toContain('[');
    expect(shown.length).toBeLessThan(raw.length);
    expect(answerBusy(false, shown, shown)).toBe(false);
  });
});
