/** How an answer becomes WhatsApp messages: the length limit and the cap on their number, applied together. */
import { describe, expect, it } from 'vitest';
import { AnswerOverMessageCapError } from '../src/errors';
import {
  OMITTED_PART_NOTICE,
  prepareWhatsAppMessages,
  WHATSAPP_MAX_MESSAGE_LENGTH,
  WHATSAPP_MAX_MESSAGES_PER_ANSWER,
} from '../src/utils/whatsappMessageSplitter';

const SOURCES = '*Sources:*\n[1] Quran 2:153';
const short = (count: number) => Array.from({ length: count }, (_, i) => `part ${i + 1}`);
/** Numbered words, so a lost or repeated stretch of text shows. */
const words = (label: string, characters: number) => {
  let text = '';
  for (let i = 0; text.length < characters; i++) text += `${label}${i} `;
  return text.trimEnd();
};
const wordsOf = (parts: string[]) => parts.join(' ').split(/\s+/).filter(Boolean);

function expectSendable(parts: string[]): void {
  expect(parts.length).toBeLessThanOrEqual(WHATSAPP_MAX_MESSAGES_PER_ANSWER);
  for (const part of parts) {
    expect([...part].length).toBeLessThanOrEqual(WHATSAPP_MAX_MESSAGE_LENGTH);
    expect(part.trim()).not.toBe('');
  }
}

describe('where a long message is cut', () => {
  /** One message of `text`, split, with the cut points shown as the text of each part. */
  const split = (text: string) => prepareWhatsAppMessages([text]).parts;

  it('prefers a paragraph break over a later space', () => {
    // A paragraph break at 3,302 and spaces all the way to the limit: the old
    // merged list always took the last space, so the break never won (issue #490).
    const text = `${'A'.repeat(3_300)}\n\n${'word '.repeat(400).trimEnd()}`;
    const parts = split(text);

    expect(parts).toHaveLength(2);
    // The break itself stays on the first part; the point is that the cut is at
    // 3,302 and not at the last space before 4,096.
    expect(parts[0]!.trimEnd()).toBe('A'.repeat(3_300));
    expect(parts[1]!.startsWith('word')).toBe(true);
  });

  it('prefers a sentence end over a later space', () => {
    // A sentence end at 3,300, then spaces to the limit, and no paragraph break.
    const text = `${'A'.repeat(3_298)}. ${'word '.repeat(400).trimEnd()}`;
    const parts = split(text);

    expect(parts).toHaveLength(2);
    expect(parts[0]!.trimEnd()).toBe(`${'A'.repeat(3_298)}.`);
    expect(parts[1]!.startsWith('word')).toBe(true);
  });

  it.each([
    ['a paragraph break', '\n\n'],
    ['a sentence end', '. '],
  ])('does not cut at %s before three quarters of the limit', (_name, boundary) => {
    // The boundary is at about 51% of the limit, with spaces to the end. Cutting
    // there would send half-empty messages; the cut is at the last space instead.
    const text = `${'A'.repeat(2_100)}${boundary}${'word '.repeat(600).trimEnd()}`;
    const parts = split(text);

    expect(parts).toHaveLength(2);
    expect([...parts[0]!].length).toBeGreaterThan(WHATSAPP_MAX_MESSAGE_LENGTH - 10);
  });

  it('takes no more than a third more messages than the length needs, on paragraph-shaped text', () => {
    // Paragraphs of 2,100 characters: a break just past half of every message,
    // the worst case for a rule that prefers paragraph breaks. Cutting at each
    // break would take 9 messages for what fits in 5.
    const paragraph = `${'word '.repeat(420).trimEnd()}`;
    const text = Array.from({ length: 9 }, () => paragraph).join('\n\n');
    const fewest = Math.ceil([...text].length / WHATSAPP_MAX_MESSAGE_LENGTH);
    const parts = split(text);

    expectSendable(parts);
    expect(wordsOf(parts)).toEqual(wordsOf([text]));
    expect(fewest).toBe(5);
    expect(parts.length).toBeLessThanOrEqual(Math.ceil((fewest * 4) / 3));
  });

  it.each([
    ['the Arabic question mark (U+061F)', '؟'],
    ['the Arabic full stop (U+06D4)', '۔'],
  ])('treats %s as a sentence end', (_name, mark) => {
    const text = `${'ا'.repeat(3_298)}${mark} ${'كلمة '.repeat(400).trimEnd()}`;
    const parts = split(text);

    expect(parts).toHaveLength(2);
    expect(parts[0]!.trimEnd()).toBe(`${'ا'.repeat(3_298)}${mark}`);
  });

  it('falls back to whitespace when there is no paragraph or sentence boundary', () => {
    const text = 'word '.repeat(1_200).trimEnd();
    const parts = split(text);

    expectSendable(parts);
    expect(wordsOf(parts)).toEqual(wordsOf([text]));
    // Every part ends at a word boundary, never mid-word.
    for (const part of parts) expect(part.trimEnd().endsWith('word')).toBe(true);
  });

  it('cuts at the limit when no boundary lies past half', () => {
    // One unbroken run: no whitespace, no sentence end, no paragraph break.
    const text = 'x'.repeat(WHATSAPP_MAX_MESSAGE_LENGTH * 2);
    const parts = split(text);

    expect(parts).toHaveLength(2);
    expect(parts[0]).toHaveLength(WHATSAPP_MAX_MESSAGE_LENGTH);
    expect(parts[1]).toHaveLength(WHATSAPP_MAX_MESSAGE_LENGTH);
  });

  it('loses no text and breaks no character when the answer is Arabic', () => {
    // Arabic words, each sentence ended by an ASCII full stop.
    const sentence = 'هذا نص عربي طويل للاختبار. ';
    const text = sentence.repeat(300).trimEnd();
    const parts = split(text);

    expectSendable(parts);
    expect(parts.join('')).toBe(text);
    // No part starts or ends with half of a surrogate pair.
    for (const part of parts) {
      expect(part).not.toMatch(/^[\uDC00-\uDFFF]/);
      expect(part).not.toMatch(/[\uD800-\uDBFF]$/);
    }
  });

  it('loses no text and breaks no emoji when the answer is full of them', () => {
    const text = '🙂 word '.repeat(1_200).trimEnd();
    const parts = split(text);

    expectSendable(parts);
    expect(parts.join('')).toBe(text);
    for (const part of parts) {
      expect(part).not.toMatch(/^[\uDC00-\uDFFF]/);
      expect(part).not.toMatch(/[\uD800-\uDBFF]$/);
    }
  });
});

describe('within the cap', () => {
  it('keeps the messages as they are, dropping blank ones', () => {
    expect(prepareWhatsAppMessages(['one', ' \n', 'two'])).toEqual({ parts: ['one', 'two'] });
    expect(prepareWhatsAppMessages(short(10))).toEqual({ parts: short(10) });
  });

  it('sends no blank message when a full-length one ends in whitespace', () => {
    const full = 'x'.repeat(WHATSAPP_MAX_MESSAGE_LENGTH);
    expect(prepareWhatsAppMessages([`${full}\n\n`]).parts).toEqual([full]);
  });
});

describe('past the cap', () => {
  it('joins only the overflow into the last message: a warning ahead of ten messages costs nothing', () => {
    const { parts, overCap } = prepareWhatsAppMessages(['warning', ...short(9), SOURCES]);
    expect(parts).toEqual(['warning', ...short(8), `part 9\n\n${SOURCES}`]);
    expect(overCap).toBeUndefined();
  });

  it('loses no text when the parts come from splitting long items', () => {
    const items = [...Array.from({ length: 6 }, (_, i) => words(`w${i}-`, 5_000)), SOURCES];
    const { parts, overCap } = prepareWhatsAppMessages(items);
    expectSendable(parts);
    expect(wordsOf(parts)).toEqual(wordsOf(items));
    expect(parts.at(-1)).toContain(SOURCES);
    expect(overCap).toBeUndefined();
  });

  it('leaves out the middle, never the start or the sources, when full messages still do not fit', () => {
    const items = [words('a', 30_000), words('b', 30_000), SOURCES];
    const { parts, overCap } = prepareWhatsAppMessages(items);

    expectSendable(parts);
    expect(parts).toHaveLength(WHATSAPP_MAX_MESSAGES_PER_ANSWER);
    expect(parts[0]!.startsWith('a0 a1 ')).toBe(true);
    expect(parts.at(-1)!.endsWith(SOURCES)).toBe(true);
    expect(parts.filter((part) => part === OMITTED_PART_NOTICE)).toHaveLength(1);
    expect(overCap).toBeInstanceOf(AnswerOverMessageCapError);
    expect(overCap!.needed).toBeGreaterThan(WHATSAPP_MAX_MESSAGES_PER_ANSWER);
  });
});
