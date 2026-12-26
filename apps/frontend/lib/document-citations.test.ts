import { describe, expect, it } from 'vitest';
import type { WireDocument } from '@/lib/api/wire-schemas';
import { parseGrades, resolveCitations, titleWithoutGrades } from '@/lib/document-citations';

// Fixtures shaped exactly as apps/api/lib/tools/search-*.ts builds them.
const doc = (title: string, context: string, data: string): WireDocument => ({
  type: 'document',
  source: { type: 'text', media_type: 'text/plain', data },
  title,
  context,
});

const quran = (ref: string, ar: string, en: string) =>
  doc(`Quran ${ref}`, 'Retrieved from the Holy Quran', JSON.stringify({ ar, en }));

const hadith = (lkId: string, number: string) =>
  doc(
    `Sahih al-Bukhari - Chapter 9: Times of the Prayers, Hadith ${number} (Grade: Sahih) (LK id ${lkId})`,
    'Retrieved from hadith collections',
    JSON.stringify({
      ar: 'أَرَأَيْتُمْ لَوْ أَنَّ نَهَرًا',
      en: 'If there was a river at the door…',
      grade: 'Sahih',
      collection: 'Sahih al-Bukhari',
      chapter: 'Times of the Prayers',
      lk_id: lkId,
    }),
  );

const tafsir = (volume: number, page: number, data: string) =>
  doc(
    `Tafsir Encyclopedia, Volume ${volume}, Page ${page}`,
    'Retrieved from Encyclopedia of Evidence-based Tafsir',
    data,
  );

const mawsuah = (volume: number, page: number, data: string) =>
  doc(
    `Encyclopedia of Islamic Jurisprudence, Volume ${volume}, Page ${page}`,
    'Retrieved from Encyclopedia of Islamic Jurisprudence',
    data,
  );

const Q_20_14 = quran('20:14', 'وَأَقِمِ ٱلصَّلَوٰةَ لِذِكْرِىٓ', 'And establish prayer for My remembrance.');
const Q_23_1 = quran('23:1', 'قَدْ أَفْلَحَ ٱلْمُؤْمِنُونَ', 'Certainly will the believers have succeeded.');
const H_528 = hadith('2_9_6_528', '528');
const T_3_12 = tafsir(3, 12, 'Chapter: On prayer\n\nPrayer is the pillar of the religion.');
const M_27_50 = mawsuah(27, 50, 'الخشوع في الصلاة هو حضور القلب');

const markers = (content: string) =>
  [...content.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1]));

describe('document → Citation field mapping', () => {
  const all = resolveCitations('Answer.', [Q_20_14, H_528, T_3_12, M_27_50], 'm').citations;

  it('maps a Qur\'an verse, with a quran.com link', () => {
    expect(all[0]).toEqual({
      id: 'm-doc-0',
      marker: 1,
      sourceType: 'quran',
      reference: "Qur'an Taha 20:14",
      sourceTitle: "The Holy Qur'an",
      arabicText: 'وَأَقِمِ ٱلصَّلَوٰةَ لِذِكْرِىٓ',
      translationText: 'And establish prayer for My remembrance.',
      url: 'https://quran.com/20/14',
    });
  });

  it('maps a hadith, without the LK id token and without a guessed link', () => {
    expect(all[1]).toEqual({
      id: 'm-doc-1',
      marker: 2,
      sourceType: 'hadith',
      reference: 'Sahih al-Bukhari 528',
      sourceTitle: 'Times of the Prayers · Grade: Sahih',
      grade: 'Sahih',
      arabicText: 'أَرَأَيْتُمْ لَوْ أَنَّ نَهَرًا',
      translationText: 'If there was a river at the door…',
    });
    expect(all[1]!.url).toBeUndefined();
  });

  it('maps an English tafsir passage, lifting its chapter line', () => {
    expect(all[2]).toMatchObject({
      sourceType: 'scholarly',
      reference: 'Tafsir Encyclopedia, Volume 3, Page 12',
      sourceTitle: 'Encyclopedia of Evidence-based Tafsir — On prayer',
      translationText: 'Prayer is the pillar of the religion.',
    });
    expect(all[2]!.arabicText).toBeUndefined();
  });

  it('shows an Arabic encyclopedia passage as Arabic', () => {
    expect(all[3]).toMatchObject({
      sourceType: 'scholarly',
      reference: 'Encyclopedia of Islamic Jurisprudence, Volume 27, Page 50',
      sourceTitle: 'Encyclopedia of Islamic Jurisprudence',
      arabicText: 'الخشوع في الصلاة هو حضور القلب',
      translationText: '',
    });
  });

  it('falls back to the raw text when a Qur\'an payload is not JSON', () => {
    const [c] = resolveCitations('x', [doc('Quran 1:1', 'Retrieved from the Holy Quran', 'not json')], 'm').citations;
    expect(c).toMatchObject({ sourceType: 'quran', reference: 'Quran 1:1', translationText: 'not json' });
  });

  it('falls back to a scholarly citation for an unknown source', () => {
    const [c] = resolveCitations('x', [doc('Some Work', 'Retrieved elsewhere', 'Passage.')], 'm').citations;
    expect(c).toMatchObject({
      sourceType: 'scholarly',
      reference: 'Some Work',
      sourceTitle: 'Retrieved elsewhere',
      translationText: 'Passage.',
    });
  });

  it('names the surah from its number, before the verse', () => {
    const refs = resolveCitations('x', [quran('17:78', 'a', 'b'), quran('114:1', 'a', 'b')], 'm')
      .citations.map((c) => c.reference);
    expect(refs).toEqual(["Qur'an Al-Isra 17:78", "Qur'an An-Nas 114:1"]);
  });

  it('keeps the bare numbers when the surah number is out of range', () => {
    const [c] = resolveCitations('x', [quran('115:1', 'a', 'b')], 'm').citations;
    expect(c!.reference).toBe("Qur'an 115:1");
  });

  it('sets no Qur\'an link when the title does not parse as surah:ayah', () => {
    const [c] = resolveCitations('x', [quran('2:255-256', 'a', 'b')], 'm').citations;
    expect(c!.url).toBeUndefined();
  });
});

describe('hadith titles as apps/api actually sends them (staging, 2026-09-25)', () => {
  const realHadith = (title: string, lkId: string, collection: string, chapter: string) =>
    doc(
      title,
      'Retrieved from hadith collections',
      JSON.stringify({ ar: 'ع', en: 'e', grade: 'Sahih - Authentic', collection, chapter, lk_id: lkId }),
    );
  const IBN_MAJA = realHadith(
    'IbnMaja - Chapter 6: Chapters Regarding Funerals, Hadith 1597 (Grade: Hasan - Good) (LK id 4_6_-1_1597)',
    '4_6_-1_1597',
    'IbnMaja',
    'Chapters Regarding Funerals',
  );
  const CUT = realHadith(
    'AbuDaud - Chapter 32: Dialects and Readings of the Qur\'an (Kitab Al-Huruf Wa Al-Qira\'at), Hadith ... (LK id 3_32_1_3869)',
    '3_32_1_3869',
    'AbuDaud',
    "Dialects and Readings of the Qur'an (Kitab Al-Huruf Wa Al-Qira'at)",
  );

  it('matches an LK id with a -1 segment', () => {
    const { content, citations } = resolveCitations(
      'Be patient at the first shock [1].\n\n**Citations**:\n' +
        '[1] Ibn Maja — Chapter 6: Chapters Regarding Funerals, Hadith 1597 (Grade: Hasan - Good) (LK id 4_6_-1_1597)\n',
      [Q_20_14, IBN_MAJA],
      'm',
    );
    expect(content).toBe('Be patient at the first shock [1].');
    expect(citations[0]!.reference).toBe('IbnMaja 1597');
  });

  it('does not match an LK id that differs only after the hyphen', () => {
    const { content } = resolveCitations(
      'Claim [1].\n\nCitations:\n[1] Ibn Maja (LK id 4_6_-1_1598)\n',
      [IBN_MAJA],
      'm',
    );
    expect(content).toBe('Claim.');
  });

  it('never reads a number out of a title apps/api cut short', () => {
    const [c] = resolveCitations('x', [CUT], 'm').citations;
    expect(c!.reference).toBe('AbuDaud');
    expect(c!.sourceTitle).toContain('Dialects and Readings');
  });
});

describe('resolving the model\'s inline markers', () => {
  it('ties each marker to the document its Citations entry names, not its position', () => {
    // The model numbers the hadith [1] and the verse [2]; documents are in the
    // opposite order.
    const { content, citations } = resolveCitations(
      'Five prayers wash sins away [1]. Establish prayer for remembrance [2].\n\n' +
        '**Citations**:\n' +
        '[1] Sahih al-Bukhari - Chapter 9, Hadith 528 (LK id 2_9_6_528)\n' +
        '    Arabic: …\n    English: …\n' +
        "[2] Qur'an 20:14\n",
      [Q_20_14, H_528],
      'm',
    );
    expect(content).toBe(
      'Five prayers wash sins away [1]. Establish prayer for remembrance [2].',
    );
    expect(citations.map((c) => [c.marker, c.reference])).toEqual([
      [1, 'Sahih al-Bukhari 528'],
      [2, "Qur'an Taha 20:14"],
    ]);
  });

  it('renumbers by first appearance, with no gaps, and pills share the numbers', () => {
    const { content, citations } = resolveCitations(
      'Humility [3]. Remembrance [1]. Again humility [3].\n\nCitations:\n' +
        "1. Qur'an 20:14\n2. Something the model made up\n3. Qur'an 23:1\n",
      [Q_20_14, Q_23_1],
      'm',
    );
    expect(content).toBe('Humility [1]. Remembrance [2]. Again humility [1].');
    expect(citations.map((c) => [c.marker, c.reference])).toEqual([
      [1, "Qur'an Al-Mu'minun 23:1"],
      [2, "Qur'an Taha 20:14"],
    ]);
  });

  it('strips only the marker whose entry does not resolve', () => {
    const { content } = resolveCitations(
      'Remembrance [1]. Unsupported claim [2].\n\nCitations:\n' +
        "[1] Qur'an 20:14\n[2] Sahih Muslim 979\n",
      [Q_20_14],
      'm',
    );
    expect(content).toBe('Remembrance [1]. Unsupported claim.');
  });

  it('does not link a hadith whose LK id is wrong, even if the title matches', () => {
    const { content, citations } = resolveCitations(
      'Wash [1]. Remember [2].\n\nCitations:\n' +
        '[1] Sahih al-Bukhari - Chapter 9, Hadith 528 (LK id 2_9_6_999)\n' +
        "[2] Qur'an 20:14\n",
      [H_528, Q_20_14],
      'm',
    );
    expect(content).toBe('Wash. Remember [1].');
    expect(citations[0]!.reference).toBe("Qur'an Taha 20:14");
  });

  it('treats an entry that names two documents as unresolved', () => {
    const { content } = resolveCitations(
      "Both verses [1]. One verse [2].\n\nCitations:\n[1] Qur'an 20:14, 23:1\n[2] Qur'an 23:1\n",
      [Q_20_14, Q_23_1],
      'm',
    );
    expect(content).toBe('Both verses. One verse [1].');
  });

  it('resolves an encyclopedia entry by work, volume and page', () => {
    const { citations } = resolveCitations(
      'Point [1].\n\nCitations:\n[1] Encyclopedia of Islamic Jurisprudence, Volume 27, Page 50\n',
      [T_3_12, M_27_50],
      'm',
    );
    expect(citations[0]!.reference).toBe('Encyclopedia of Islamic Jurisprudence, Volume 27, Page 50');
  });

  it('does not match a tafsir entry to a jurisprudence page with the same numbers', () => {
    const { content } = resolveCitations(
      'Point [1].\n\nCitations:\n[1] Tafsir Encyclopedia, Volume 27, Page 50\n',
      [M_27_50, Q_20_14],
      'm',
    );
    // Nothing resolved → fallback: no markers, document order.
    expect(content).toBe('Point.');
  });

  it('lists uncited documents after the cited ones', () => {
    const { citations } = resolveCitations(
      "Remember [1].\n\nCitations:\n[1] Qur'an 20:14\n",
      [H_528, Q_20_14, T_3_12],
      'm',
    );
    expect(citations.map((c) => [c.marker, c.id])).toEqual([
      [1, 'm-doc-1'],
      [2, 'm-doc-0'],
      [3, 'm-doc-2'],
    ]);
  });

  it('keeps a [N](url) link label untouched', () => {
    const { content } = resolveCitations(
      "See [1](https://quran.com) and [1].\n\nCitations:\n[1] Qur'an 20:14\n",
      [Q_20_14],
      'm',
    );
    expect(content).toBe('See [1](https://quran.com) and [1].');
  });

  it('always removes the Citations section', () => {
    const { content } = resolveCitations(
      "Remember [1].\n\n## Citations\n[1] Qur'an 20:14\n    Arabic: …\n",
      [Q_20_14],
      'm',
    );
    expect(content).not.toMatch(/citations/i);
  });

  // Issue #160: the same headings as an answer without documents.
  it.each(['References:', '**Sources:**', '## Sources', 'REFERENCES'])(
    'resolves markers from a "%s" list and removes it',
    (heading) => {
      const { content, citations } = resolveCitations(
        `Remember [1]. Succeed [2].\n\n${heading}\n[1] Qur'an 23:1\n[2] Qur'an 20:14\n`,
        [Q_20_14, Q_23_1],
        'm',
      );
      expect(content).toBe('Remember [1]. Succeed [2].');
      expect(citations.map((c) => c.id)).toEqual(['m-doc-1', 'm-doc-0']);
    },
  );

  it.each(['Citations', 'References', 'Sources'])(
    'cuts a closing sentence along with a "%s" list, and still resolves its markers',
    (word) => {
      const { content, citations } = resolveCitations(
        `Remember [1].\n\n**${word}**:\n[1] Qur'an 20:14\n\nAnd Allah knows best.`,
        [Q_23_1, Q_20_14],
        'm',
      );
      expect(content).toBe('Remember [1].');
      expect(citations.map((c) => c.id)).toEqual(['m-doc-1', 'm-doc-0']);
    },
  );

  // The prose is numbered against the first list: from the second, `[1]` would open 23:1.
  it.each(['Citations', 'Sources'])(
    'opens the first list\'s source when a second list, titled "%s", follows',
    (second) => {
      const { content, citations } = resolveCitations(
        `Remember [1].\n\nCitations:\n[1] Qur'an 20:14\n\n${second}:\n[1] Qur'an 23:1`,
        [Q_23_1, Q_20_14],
        'm',
      );
      expect(content).toBe('Remember [1].');
      expect(citations[0]).toMatchObject({ marker: 1, reference: "Qur'an Taha 20:14" });
    },
  );

  it.each([
    ['1)', "1) Qur'an 20:14"],
    ['a numbered link', "[1](https://quran.com/20/14) Qur'an 20:14"],
  ])('resolves markers from a "Citations" list numbered with %s', (_, list) => {
    const { content, citations } = resolveCitations(
      `Remember [1].\n\nCitations:\n${list}`,
      [Q_23_1, Q_20_14],
      'm',
    );
    expect(content).toBe('Remember [1].');
    expect(citations[0]).toMatchObject({ marker: 1, reference: "Qur'an Taha 20:14" });
  });

  it('reads the real list when a like-titled content section follows it', () => {
    const { content, citations } = resolveCitations(
      "Remember [1].\n\nCitations:\n[1] Qur'an 20:14\n\n## Sources\nThe Qur'an, then the Sunnah.",
      [Q_23_1, Q_20_14],
      'm',
    );
    expect(content).toBe('Remember [1].');
    expect(citations.map((c) => c.id)).toEqual(['m-doc-1', 'm-doc-0']);
  });

  it.each([
    ['Citations', "The Qur'an, as in 23:1, comes first."],
    ['Sources', "1. The Qur'an, as in 23:1, comes first."],
  ])(
    'reads the list, keeping real content under an earlier "%s" heading',
    (first, line) => {
      const body = `Remember [1].\n\n## ${first}\n${line}\n\nThen the Sunnah.`;
      const { content, citations } = resolveCitations(
        `${body}\n\n**Citations:**\n[1] Qur'an 20:14\n`,
        [Q_23_1, Q_20_14],
        'm',
      );
      expect(content).toBe(body);
      expect(citations.map((c) => c.id)).toEqual(['m-doc-1', 'm-doc-0']);
    },
  );

  it.each([
    ['prose', '## Sources\nThe Qur\'an (20:14), then the Sunnah.'],
    ['prose, then later sections', '## Sources\nThe Qur\'an.\n\n## Rulings\nPrayer is due.'],
    ['a bulleted list', '**References**\n- The Qur\'an, as in 20:14\n- The Sunnah'],
    ['numbered content that ends the answer', '## Sources\n1. The Qur\'an, as in 20:14\n2. The Sunnah'],
    ['a numbered link', '## Sources\n[1](https://quran.com) Read more.\n\n## Rulings\nPrayer is due.'],
    ['numbered content, then a later section', '## Sources\n1. The Qur\'an, as in 20:14\n2. The Sunnah\n\n## Rulings\nPrayer is due.'],
  ])('keeps the answer\'s own section titled like a source list: %s', (_, section) => {
    const { content, citations } = resolveCitations(`Remember.\n\n${section}`, [Q_20_14], 'm');
    expect(content).toBe(`Remember.\n\n${section}`);
    expect(citations.map((c) => c.id)).toEqual(['m-doc-0']);
  });

  it.each([
    'Remember.\n\n## Sources of Islamic law\nThe Qur\'an, then the Sunnah.',
    'The jurists rank their sources: the Qur\'an, then the Sunnah.',
  ])('keeps a near-miss of a source-list heading: %j', (answer) => {
    expect(resolveCitations(answer, [Q_20_14], 'm').content).toBe(answer);
  });

  it('falls back when there is no Citations list: every marker removed, document order', () => {
    const { content, citations } = resolveCitations(
      'Remember [1]. Wash [2].',
      [H_528, Q_20_14],
      'm',
    );
    expect(content).toBe('Remember. Wash.');
    expect(markers(content)).toEqual([]);
    expect(citations.map((c) => c.reference)).toEqual(['Sahih al-Bukhari 528', "Qur'an Taha 20:14"]);
  });

  it('falls back when no entry matches', () => {
    const { content, citations } = resolveCitations(
      'Claim [1].\n\nCitations:\n[1] Sahih Muslim 979\n',
      [Q_20_14],
      'm',
    );
    expect(content).toBe('Claim.');
    expect(citations).toHaveLength(1);
  });

  it('resolves by exact title when the entry carries no stronger key', () => {
    const other = doc('Riyad as-Salihin 1', 'Retrieved elsewhere', 'Passage.');
    const { content, citations } = resolveCitations(
      'Claim [1].\n\nCitations:\n[1] Riyad as-Salihin 1\n',
      [Q_20_14, other],
      'm',
    );
    expect(content).toBe('Claim [1].');
    expect(citations[0]!.reference).toBe('Riyad as-Salihin 1');
  });
});

// Issue #194: Kalimat's `grade_en` for a hadith with several graders.
const MULTI_GRADE = "1: Sahih\n2:\n3: Sahih Mauquf\n4: The chain is da'if";

describe('parseGrades', () => {
  it('keeps a single grade whole', () => {
    expect(parseGrades('Sahih')).toEqual(['Sahih']);
  });

  it('is empty for no grade', () => {
    expect(parseGrades('')).toEqual([]);
    expect(parseGrades(undefined)).toEqual([]);
  });

  it('splits numbered lines and drops a grader with no verdict', () => {
    expect(parseGrades(MULTI_GRADE)).toEqual(['Sahih', 'Sahih Mauquf', "The chain is da'if"]);
  });

  it('ignores blank lines and CRLF between entries', () => {
    expect(parseGrades('1: Sahih\r\n\r\n2: Hasan\n\n')).toEqual(['Sahih', 'Hasan']);
  });

  it('splits numbered entries run together on one line', () => {
    expect(parseGrades('1: Sahih 2: Hasan 3:')).toEqual(['Sahih', 'Hasan']);
  });

  it('does not cut a single grade that merely contains a colon or a number', () => {
    expect(parseGrades('Hasan: according to Al-Albani')).toEqual(['Hasan: according to Al-Albani']);
    expect(parseGrades('Sahih (see 2: note)')).toEqual(['Sahih (see 2: note)']);
  });

  it('drops a repeated verdict', () => {
    expect(parseGrades('1: Sahih\n2: Sahih')).toEqual(['Sahih']);
  });
});

describe('a hadith graded several times (issue #194)', () => {
  const graded = doc(
    `Sunan Abi Dawud - Chapter 1: Purification (Kitab Al-Taharah), Hadith 61 (Grade: ${MULTI_GRADE}) (LK id 3_1_-1_61)`,
    'Retrieved from hadith collections',
    JSON.stringify({
      ar: 'مِفْتَاحُ الصَّلَاةِ الطُّهُورُ',
      en: 'The key to prayer is purification…',
      grade: MULTI_GRADE,
      collection: 'Sunan Abi Dawud',
      chapter: 'Purification (Kitab Al-Taharah)',
      lk_id: '3_1_-1_61',
    }),
  );
  const [c] = resolveCitations('Answer.', [graded], 'm').citations;

  it('titles it with the first verdict and a count, on one line', () => {
    expect(c!.reference).toBe('Sunan Abi Dawud 61');
    expect(c!.sourceTitle).toBe('Purification (Kitab Al-Taharah) · Grade: Sahih (+2 more)');
    expect(c!.sourceTitle).not.toMatch(/\n/);
  });

  it('carries every verdict for the folio, empties dropped', () => {
    expect(c!.grade).toBe('Sahih');
    expect(c!.grades).toEqual(['Sahih', 'Sahih Mauquf', "The chain is da'if"]);
    expect(titleWithoutGrades(c!)).toBe('Purification (Kitab Al-Taharah)');
  });

  it('keeps line breaks out of the reference when it falls back to the title', () => {
    const noCollection = doc(
      graded.title,
      graded.context!,
      JSON.stringify({ grade: MULTI_GRADE, lk_id: '3_1_-1_61' }),
    );
    const [f] = resolveCitations('Answer.', [noCollection], 'm').citations;
    expect(f!.reference).not.toMatch(/\n/);
  });

  it('leaves a single-grade hadith without a grades list', () => {
    const [single] = resolveCitations('Answer.', [H_528], 'm').citations;
    expect(single!.grades).toBeUndefined();
    expect(titleWithoutGrades(single!)).toBe('Times of the Prayers · Grade: Sahih');
  });
});

describe('LK ids the model wrote into the answer body (issue #251)', () => {
  it('scrubs them while keeping the markers that resolve', () => {
    const { content, citations } = resolveCitations(
      'Hadith (Sahih Bukhari) — "If there was a river…" (LK id 2_9_6_528) [1]\n' +
        '- Ibn Maja — "Patience is at the first shock." (LK id 4_6_-1_1597) [2]\n\n' +
        'Citations:\n[1] Sahih al-Bukhari (LK id 2_9_6_528)\n[2] Ibn Maja (LK id 4_6_-1_1597)\n',
      [H_528, hadith('4_6_-1_1597', '1597')],
      'm',
    );
    expect(content).toBe(
      'Hadith (Sahih Bukhari) — "If there was a river…" [1]\n' +
        '- Ibn Maja — "Patience is at the first shock." [2]',
    );
    expect(citations.map((c) => c.marker)).toEqual([1, 2]);
  });

  it('scrubs them when nothing resolves', () => {
    const { content } = resolveCitations(
      'Be regular (LK id 9_9_-1_9) [1].',
      [H_528],
      'm',
    );
    expect(content).toBe('Be regular.');
  });
});

describe("a translation's footnote marks (#506)", () => {
  const mark = '<sup foot_note=154649> 1 </sup>';
  const verse = (note: string) =>
    quran('15:87', 'وَلَقَدْ ءَاتَيْنَٰكَ سَبْعًا', `and the Grand Qur’ân.${note}`);
  const answer = (note: string) =>
    [
      `Allah calls it "the Grand Qur’ân.${note}" [2] and prayer is a pillar [1].`,
      '',
      '**Citations:**',
      '[1] Tafsir Encyclopedia, Volume 3, Page 12',
      `[2] Quran 15:87 - "and the Grand Qur’ân.${note}"`,
    ].join('\n');

  it('are not shown on the card', () => {
    const [card] = resolveCitations('Answer.', [verse(` ${mark}`)], 'm').citations;
    expect(card!.translationText).toBe('and the Grand Qur’ân.');
  });

  it('are not shown for any other kind of source', () => {
    const { citations } = resolveCitations(
      'Answer.',
      [
        tafsir(3, 12, `Prayer ${mark} is the pillar.`),
        mawsuah(27, 50, `الخشوع ${mark} في الصلاة`),
        doc('Other', 'A book', `Text ${mark} here.`),
      ],
      'm',
    );
    expect(citations.map((c) => c.arabicText ?? c.translationText)).toEqual([
      'Prayer is the pillar.',
      'الخشوع في الصلاة',
      'Text here.',
    ]);
  });

  it('do not change which source a marker opens', () => {
    const marked = resolveCitations(answer(` ${mark}`), [T_3_12, verse(` ${mark}`), Q_23_1], 'm');
    expect(marked).toEqual(resolveCitations(answer(''), [T_3_12, verse(''), Q_23_1], 'm'));
    expect(marked.content).toBe(
      'Allah calls it "the Grand Qur’ân." [1] and prayer is a pillar [2].',
    );
    expect(marked.citations.map((c) => c.id)).toEqual(['m-doc-1', 'm-doc-0', 'm-doc-2']);
  });
});
