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
