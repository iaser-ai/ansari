import { describe, expect, it } from 'vitest';
import { stripStreamingCitations, stripUnbackedCitations } from '@/lib/citations';
import { stripTranslationNotes } from '@/lib/translation-notes';

const NOTE = '<sup foot_note=154649> 1 </sup>';

describe('stripTranslationNotes (#506)', () => {
  it.each([
    // Served on staging: Qur'an 15:87, Al-Hilali & Khan.
    [`and the Grand Qur’ân. ${NOTE}`, 'and the Grand Qur’ân.'],
    // The forms quran.com writes: unspaced, and with a quoted id.
    ['the Lord<sup foot_note=154319>1</sup> of the ‘Âlamîn', 'the Lord of the ‘Âlamîn'],
    ['Praise<sup foot_note="176998">1</sup> be to Allah', 'Praise be to Allah'],
    ["Praise<sup foot_note='176998'>12</sup> be to Allah", 'Praise be to Allah'],
  ])('removes the mark and its number: %s', (raw, shown) => {
    expect(stripTranslationNotes(raw)).toBe(shown);
  });

  it.each([
    [`Your Grace ${NOTE} , not the way`, 'Your Grace, not the way'],
    [`the Book ${NOTE} of Allah`, 'the Book of Allah'],
    [`(Al-Fâtihah ${NOTE} ) and`, '(Al-Fâtihah) and'],
    [`Allah, ${NOTE} ${NOTE} the Merciful`, 'Allah, the Merciful'],
    [`He said: ${NOTE} "Enter"`, 'He said: "Enter"'],
    ['He said: <sup foot_note=1>1</sup>"Enter"', 'He said: "Enter"'],
    [`He said: "Enter. ${NOTE} "`, 'He said: "Enter."'],
    [`${NOTE} Praise be`, 'Praise be'],
    ['captive.<sup foot_note="1">1</sup>Then', 'captive. Then'],
    [`first ${NOTE}\nsecond`, 'first\nsecond'],
    [`*the Grand Qur’ân. ${NOTE}*`, '*the Grand Qur’ân.*'],
  ])('leaves no doubled space and none before punctuation: %s', (raw, shown) => {
    expect(stripTranslationNotes(raw)).toBe(shown);
  });

  it.each([
    'if 3 < 5 and 7 > 2 then',
    'x<sup>2</sup>',
    '<sup class="n">1</sup>',
    '<sup foot_note=abc>1</sup>',
    '<sup foot_note=1>see the note</sup>',
    '<sup foot_note=1> 1',
    'the word foot_note=154649 and <b>bold</b>',
    'two  spaces , kept as served',
  ])('leaves text that is not a mark alone: %s', (raw) => {
    expect(stripTranslationNotes(raw)).toBe(raw);
  });
});

describe('footnote marks in an answer (#506)', () => {
  it('are removed from prose that quotes a translation', () => {
    expect(stripUnbackedCitations(`> "the Grand Qur’ân. ${NOTE}" [1]`)).toBe(
      '> "the Grand Qur’ân."',
    );
  });

  it('never flash while the answer is still streaming', () => {
    const raw = `the Lord ${NOTE} of the worlds`;
    for (let end = 1; end <= raw.length; end++) {
      expect('the Lord of the worlds').toContain(stripStreamingCitations(raw.slice(0, end)));
    }
  });

  it('do not hold back other text with a <', () => {
    for (const raw of ['3 < 5', 'a <b', 'a <sup>2', 'a <sup class']) {
      expect(stripStreamingCitations(raw)).toBe(raw);
    }
  });
});
