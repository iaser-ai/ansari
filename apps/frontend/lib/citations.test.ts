import { describe, expect, it } from 'vitest';
import {
  stripInlineCitationMetadata,
  stripStreamingCitations,
  stripUnbackedCitations,
} from '@/lib/citations';

const PROSE = 'Slow down enough to notice what you are reciting.';

describe('stripUnbackedCitations', () => {
  it.each([
    ['plain', 'Citations:'],
    ['bold', '**Citations:**'],
    ['bold, colon outside', '**Citations**:'],
    ['underscore bold', '__Citations:__'],
    ['ATX heading', '## Citations'],
    ['no colon', 'Citations'],
    ['uppercase', 'CITATIONS:'],
  ])('cuts a trailing %s heading and everything after it', (_, heading) => {
    const content = `${PROSE}\n\n${heading}\n1. Qur'an 20:14\n2. Bukhari 528\n`;
    expect(stripUnbackedCitations(content)).toBe(PROSE);
  });

  // Issue #160: the model does not always title its list "Citations".
  it.each(
    ['References', 'Sources'].flatMap((word) => [
      `${word}:`,
      `**${word}:**`,
      `**${word}**:`,
      `__${word}:__`,
      `## ${word}`,
      word,
      `${word.toUpperCase()}:`,
    ]),
  )('cuts a trailing "%s" heading and everything after it', (heading) => {
    const content = `${PROSE} [1]\n\n${heading}\n[1] Qur'an 20:14\n[2] Bukhari 528\n`;
    expect(stripUnbackedCitations(content)).toBe(PROSE);
  });

  it.each([
    ['Citations', 'Citations'],
    ['Sources', 'Citations'],
    ['Citations', 'References'],
  ])('keeps real content under an earlier "%s" heading, cutting the list (%s)', (first, last) => {
    const body = `${PROSE}\n\n## ${first}\nThe jurists cite the Qur'an first.\n\n## Practice\nPray on time.`;
    expect(stripUnbackedCitations(`${body}\n\n**${last}:**\n[1] Qur'an 20:14\n`)).toBe(body);
  });

  it.each([
    'The jurists rank their sources: the Qur\'an, then the Sunnah.',
    'Sources: the Qur\'an and the Sunnah.',
    '## Sources of Islamic law\nThe Qur\'an, then the Sunnah.',
    '**References to prayer**\nThere are many.',
    'Two kinds exist.\n- Sources\n- Rulings',
    '## Resources\nRead widely.',
  ])('keeps a near-miss of a source-list heading: %j', (content) => {
    expect(stripUnbackedCitations(content)).toBe(content);
  });

  it('does not stall on headings padded with spaces', () => {
    const pad = ' '.repeat(2000);
    const body = `${pad}Sources${pad}\nReal content.\n${pad}Sources${pad}x${pad}.`;
    const started = performance.now();
    expect(stripUnbackedCitations(`${body}\n\nReferences:\n[1] Qur'an 20:14`)).toBe(body);
    expect(stripStreamingCitations(body)).toBe(body);
    // No whole heading here, so the unfinished-heading pattern sees the padding too.
    const unfinished = `Prose.\n${pad}**${pad}Sourc${pad}`;
    expect(stripStreamingCitations(`${unfinished}x`)).toBe(`${unfinished}x`);
    expect(stripStreamingCitations(unfinished)).toBe('Prose.');
    // Takes milliseconds; adjacent runs of spaces in a pattern took seconds or more.
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('keeps prose that merely mentions citations mid-sentence', () => {
    const content = 'The scholars list citations: the Qur\'an and the Sunnah.';
    expect(stripUnbackedCitations(content)).toBe(content);
  });

  it('removes bare markers with the space before them', () => {
    expect(stripUnbackedCitations('Establish prayer [1]. Be humble [2][3].')).toBe(
      'Establish prayer. Be humble.',
    );
    expect(stripUnbackedCitations('Establish prayer[1].')).toBe(
      'Establish prayer.',
    );
  });

  it('removes markers and the section together', () => {
    const content = `${PROSE} [1]\n\n**Citations:**\n[1] Qur'an 20:14`;
    expect(stripUnbackedCitations(content)).toBe(PROSE);
  });

  it('leaves text with no citation shapes unchanged', () => {
    expect(stripUnbackedCitations(PROSE)).toBe(PROSE);
    expect(stripUnbackedCitations('')).toBe('');
  });

  it('leaves bracket near-misses alone', () => {
    const content = 'See [a], [] and [1a] and array[i], and [1](https://quran.com).';
    expect(stripUnbackedCitations(content)).toBe(content);
  });
});

const ANSWER =
  'Zakat is due on wealth held a lunar year above the nisab [1]. ' +
  'The rate is 2.5% [2][3].\n\n- Gold: 85g\n- Silver: 595g\n\n' +
  "**Citations:**\n\n[1] Qur'an 9:60\n[2] Bukhari 1447\n[3] Abi Dawud 1573\n";

/** Replays the thread's onEvent path: display = clean(whole raw so far). */
function frames(text: string, size: number) {
  const shown: string[] = [];
  for (let end = size; end < text.length + size; end += size) {
    shown.push(stripStreamingCitations(text.slice(0, end)));
  }
  return shown;
}

describe('stripStreamingCitations', () => {
  it.each([1, 3, 7, 16])(
    'never shows a half-written marker or heading (chunks of %i)',
    (size) => {
      for (const frame of frames(ANSWER, size)) {
        expect(frame).not.toMatch(/\[\d*\]?$|\[\d+\]|\bcit\w*:?\**$/i);
      }
    },
  );

  it.each([1, 3, 7, 16])(
    'ends exactly where the persisted answer does (chunks of %i)',
    (size) => {
      expect(frames(ANSWER, size).at(-1)).toBe(
        stripUnbackedCitations(ANSWER),
      );
    },
  );

  it.each(['References', 'Sources'])('never flashes a half-written "%s" heading', (word) => {
    const answer = ANSWER.replace('Citations', word);
    for (const frame of frames(answer, 1)) {
      expect(frame).not.toMatch(/\n[*_# ]*[rs]\w*:?\**$/i);
    }
    expect(frames(answer, 1).at(-1)).toBe(stripUnbackedCitations(answer));
    expect(stripStreamingCitations('595g\n\nReferring to')).toBe('595g\n\nReferring to');
    expect(stripStreamingCitations('595g\n\n## Sources of')).toBe('595g\n\n## Sources of');
  });

  it('holds back an unfinished tail, and shows it once it proves to be prose', () => {
    expect(stripStreamingCitations('above the nisab [1')).toBe(
      'above the nisab',
    );
    expect(stripStreamingCitations('595g\n\n**Citat')).toBe('595g');
    expect(stripStreamingCitations('595g\n\nCit')).toBe('595g');
    expect(stripStreamingCitations('595g\n\nCiting the hadith')).toBe(
      '595g\n\nCiting the hadith',
    );
  });
});

/**
 * The answer from issue #251's screenshot: the model's own "Evidence:" list,
 * each source quoted with its raw LK id beside the proper `[N]` marker.
 */
const EVIDENCE_ANSWER =
  'One small step: guard the five prayers on time.\n\n' +
  '**Evidence:**\n\n' +
  '- Hadith (Sahih Bukhari) — "The most beloved deed to Allah is the most regular and constant even if it were little." (LK id 1_77_43_5861) [1]\n' +
  '- Hadith (Sunan Abi Dawud) — "The first matter the servant will be brought to account for is the prayer." (LK id 2_6_30_1807) [2]\n' +
  '- Hadith (Sunan Ibn Majah) — "Take on only as much as you can do of good deeds." (LK id 4_37_-1_4298) [3]\n\n' +
  '**Citations:**\n' +
  '[1] Sahih al-Bukhari, Hadith 5861 (LK id 1_77_43_5861)\n' +
  '[2] Sunan Abi Dawud, Hadith 1807 (LK id 2_6_30_1807)\n' +
  '[3] Sunan Ibn Majah, Hadith 4298 (LK id 4_37_-1_4298)\n';

/** Answers whose OWN section has the title of a source list (PR #579 review). */
const CONTENT_SECTIONS: [string, string][] = [
  ['prose', '## Sources\nIslamic law rests on four sources, first the Qur\'an.'],
  ['prose, then later sections', '## Sources\n\nThe Qur\'an, then the Sunnah.\n\n## Rulings\n\nPrayer is due five times a day.'],
  ['a bulleted list', '**References**\n- **The Qur\'an**: the word of Allah.\n- **The Sunnah**: the example of the Prophet.'],
  ['numbered content, then a later section', '## Sources\n1. The Qur\'an\n2. The Sunnah\n\n## Rulings\nPrayer is due.'],
  ['numbered content, then a section with no blank line', '## Sources\n1. The Qur\'an\n2. The Sunnah\n**Rulings**\nPrayer is due.'],
  ['numbered content, then prose', 'Sources:\n1. The Qur\'an\n2. The Sunnah\n\nThe jurists add consensus and analogy.'],
  ['numbered content that ends the answer', '## Sources\n1. The Qur\'an\n2) The Sunnah'],
  ['a numbered link, then a later section', '## Sources\n[1](https://quran.com) Read more.\n\n## Rulings\nPrayer is due.'],
  ['another heading', '## Sources\n### The Qur\'an\nThe word of Allah.'],
  ['prose that opens with a number', '## Sources\n4 are agreed upon by the jurists.'],
];

/** Source lists in the shapes the prompt asks for and recorded answers have. */
const SOURCE_LISTS: [string, string][] = [
  ['[N] with indented texts', "[1] Quran 2:153\n    Arabic: …\n    English: O you who believe.\n[2] Sahih Bukhari, Hadith 1302\n    Arabic: …"],
  ['blank lines around and between', "\n[1] Quran 2:286\n    English: Allah does not require.\n\n[2] Tafsir Encyclopedia, Volume 4, Page 731\n\n    Arabic: …\n"],
  ['texts not indented', "[1] Quran 2:153\nArabic: …\nEnglish: O you who believe.\n\n**Arabic:** …\n\n[2] Quran 20:14"],
  ['bulleted or bold numbers', "- [1] Quran 2:153\n**[2]** Quran 20:14"],
  ['a title wrapped onto the next line', "[1] Sahih Bukhari, Book of Funerals,\nHadith 1302"],
  ['a closing sentence after it', "[1] Quran 2:153\n    English: O you who believe.\n\nAnd Allah knows best."],
  ['nothing under the heading', ''],
];

describe('a section titled like a source list is cut only when it is one', () => {
  // "Citations" is rare as a real title, so its list may be numbered any way the parser reads.
  it.each([
    ['1.', "1. Qur'an 20:14\n2. Bukhari 528"],
    ['1)', "1) Qur'an 20:14\n2) Bukhari 528"],
    ['bold 1.', "**1.** Qur'an 20:14"],
    ['a numbered link', "[1](https://quran.com/20/14) Qur'an 20:14"],
    ['1., then a closing sentence', "1. Qur'an 20:14\n\nAnd Allah knows best."],
  ])('cuts a "Citations" list numbered with %s', (_, list) => {
    const answer = `${PROSE}\n\n**Citations**:\n${list}`;
    expect(stripUnbackedCitations(answer)).toBe(PROSE);
    for (const size of [1, 3, 7, 16]) {
      for (const frame of frames(answer, size)) expect(PROSE.startsWith(frame)).toBe(true);
    }
  });

  it.each(['Citations', 'Sources'])('cuts two lists in a row, the second titled "%s"', (second) => {
    const answer = `${PROSE} [1]\n\nCitations:\n[1] Quran 20:14\n\n${second}:\n[1] Quran 2:153`;
    expect(stripUnbackedCitations(answer)).toBe(PROSE);
    for (const frame of frames(answer, 1)) expect(PROSE.startsWith(frame)).toBe(true);
  });

  // The list closes the answer, so what comes after it goes with it, as before #160.
  it.each([
    ['content', '## Sources\nThe Qur\'an, then the Sunnah.'],
    ['nothing', '## Sources'],
  ])('a like-titled heading with %s after a real list: cut from the list\'s own heading', (_, later) => {
    const answer = `${PROSE}\n\n**Citations**:\n[1] Quran 2:153\n\n${later}`;
    expect(stripUnbackedCitations(answer)).toBe(PROSE);
    for (const frame of frames(answer, 1)) expect(PROSE.startsWith(frame)).toBe(true);
  });

  it.each(CONTENT_SECTIONS)('keeps the answer\'s own section: %s', (_, section) => {
    const answer = `${PROSE}\n\n${section}`;
    expect(stripUnbackedCitations(answer)).toBe(answer);
  });

  it.each(SOURCE_LISTS)('cuts a source list: %s', (_, list) => {
    for (const heading of ['**Citations**:', '## Sources', 'References:']) {
      expect(stripUnbackedCitations(`${PROSE}\n\n${heading}\n${list}`)).toBe(PROSE);
    }
  });

  it.each(CONTENT_SECTIONS)('streams the answer\'s own section, whole at the end: %s', (_, section) => {
    const answer = `${PROSE}\n\n${section}`;
    for (const size of [1, 3, 7, 16]) {
      const shown = frames(answer, size);
      expect(shown.at(-1)).toBe(answer);
      // Everything shown is a beginning of the answer: held back at most, never altered.
      for (const frame of shown) expect(answer.startsWith(frame)).toBe(true);
    }
  });

  it.each(SOURCE_LISTS)('never flashes a source list while it streams: %s', (_, list) => {
    const answer = `${PROSE}\n\n## Sources\n${list}`;
    for (const size of [1, 3, 7, 16]) {
      for (const frame of frames(answer, size)) expect(PROSE.startsWith(frame)).toBe(true);
      expect(frames(answer, size).at(-1)).toBe(PROSE);
    }
  });

  it('holds a heading back until its first line tells, then shows it', () => {
    const heading = `${PROSE}\n\n## Sources`;
    for (const tail of ['', '\n', '\n\n', '\n[', '\n[1', '\n- ', '\n**']) {
      expect(stripStreamingCitations(heading + tail)).toBe(PROSE);
    }
    expect(stripStreamingCitations(`${heading}\nThe`)).toBe(`${heading}\nThe`);
    expect(stripStreamingCitations(`${heading}\n- The`)).toBe(`${heading}\n- The`);
  });
});

describe('stripInlineCitationMetadata', () => {
  it('scrubs every LK id from the screenshot answer, -1 segment included', () => {
    const shown = stripUnbackedCitations(EVIDENCE_ANSWER);
    expect(shown).not.toMatch(/LK id|1_77_43_5861|2_6_30_1807|4_37_-1_4298/);
    expect(shown).toBe(
      'One small step: guard the five prayers on time.\n\n' +
        '**Evidence:**\n\n' +
        '- Hadith (Sahih Bukhari) — "The most beloved deed to Allah is the most regular and constant even if it were little."\n' +
        '- Hadith (Sunan Abi Dawud) — "The first matter the servant will be brought to account for is the prayer."\n' +
        '- Hadith (Sunan Ibn Majah) — "Take on only as much as you can do of good deeds."',
    );
  });

  it.each([
    ['parenthetical', 'Be regular (LK id 1_77_43_5861) [1].', 'Be regular [1].'],
    ['colon', 'Be regular (LK id: 4_37_-1_4298).', 'Be regular.'],
    ['square brackets', 'Be regular [LK id 2_6_30_1807].', 'Be regular.'],
    ['any case', 'Be regular (lk ID 2_6_30_1807).', 'Be regular.'],
    ['two ids', 'Be regular (LK id 1_2_3_4, LK id 5_6_-1_8).', 'Be regular.'],
    ['beside a source, after', 'Be regular (Bukhari, LK id 1_2_3_4).', 'Be regular (Bukhari).'],
    ['beside a source, before', 'Be regular (LK id 1_2_3_4; Bukhari).', 'Be regular (Bukhari).'],
    ['after a dash', 'Be regular — LK id 1_2_3_4.', 'Be regular.'],
    ['bare', 'Be regular LK id 1_2_3_4 always.', 'Be regular always.'],
  ])('removes an inline id: %s', (_, body, expected) => {
    expect(stripInlineCitationMetadata(body)).toBe(expected);
  });

  it.each([
    'Scholars use a hadith ID system to number each report.',
    'The LK collection numbers its hadith; the id is internal.',
    'See Tafsir Ibn Kathir, Volume 3, Page 45 (vol. 3, p. 45).',
    'Linked (Bukhari 5861) and BLK id 12 and LKid 1_2_3.',
  ])('leaves a near-miss alone: %s', (prose) => {
    expect(stripInlineCitationMetadata(prose)).toBe(prose);
  });

  it.each([1, 3, 7, 16])(
    'never shows a half-written id while streaming (chunks of %i)',
    (size) => {
      const shown = frames(EVIDENCE_ANSWER, size);
      for (const frame of shown) expect(frame).not.toMatch(/\bLK\b|\(L$|\d_\d/i);
      expect(shown.at(-1)).toBe(stripUnbackedCitations(EVIDENCE_ANSWER));
    },
  );

  it('shows a held-back L once it proves to be prose', () => {
    expect(stripStreamingCitations('a little (L')).toBe('a little');
    expect(stripStreamingCitations('a little (Lo')).toBe('a little (Lo');
    expect(stripStreamingCitations('a little (LK id 1_77')).toBe('a little');
  });
});
