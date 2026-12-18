/**
 * Which script a piece of answer text is written in — the one question
 * the answer's typesetting needs answered about Arabic.
 *
 * Two things hang on it. A line of Qur'an or hadith is set apart from
 * the prose around it (`lib/markdown.ts` lifts it into a `passage`), and
 * every other block has its base direction pinned rather than left to
 * the platform's first-strong-character guess, which is what used to
 * turn an English translation right-to-left whenever the Arabic it
 * translates opened the same block.
 *
 * "Arabic" here is the Arabic *script*, so Urdu and Persian count too:
 * the question is how the text runs and which face can set it, not
 * which language it is.
 */

const LETTER = /\p{L}/gu;
/**
 * A *letter* in Arabic script. The script also holds Arabic-Indic
 * digits (`١`, as in an ayah number `﴿١﴾`) and Qur'anic annotation marks
 * (`ۢ`), which are not letters; counting them alongside letters made a
 * numbered verse look like it had more Arabic than letters, and fail.
 */
const ARABIC_LETTER = /(?=\p{L})\p{Script=Arabic}/gu;

/** The share of a text's letters that are in Arabic script (0 with no letters). */
function arabicShare(text: string): number {
  const letters = text.match(LETTER)?.length ?? 0;
  if (letters === 0) return 0;
  return (text.match(ARABIC_LETTER)?.length ?? 0) / letters;
}

/** More than half the letters are Arabic script. */
export function isMostlyArabic(text: string): boolean {
  return arabicShare(text) > 0.5;
}

/**
 * The direction a whole answer reads in.
 *
 * An answer written in Arabic or Urdu (the facilitator answers in the
 * reader's language) reads right-to-left throughout. An English answer
 * that quotes a great deal of Arabic stays left-to-right: its
 * translations and explanation outweigh the verses they translate, and
 * the bar sits above an even split so a verse-heavy English answer does
 * not tip over.
 */
// physical-direction: an answer reads in the direction of its own script,
// never the interface's.
export function answerDirection(source: string): 'ltr' | 'rtl' {
  return arabicShare(source) > 0.6 ? 'rtl' : 'ltr';
}

/** A letter of a right-to-left script: Hebrew, Arabic, Syriac, Thaana, N'Ko and their kin (bidi class R or AL). */
const RTL_LETTER =
  /(?=\p{L})[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Samaritan}\p{Script=Mandaic}\p{Script=Adlam}\p{Script=Hanifi_Rohingya}]/u;
const LETTER_ONE = /\p{L}/u;
const ISOLATE_OPEN = /[\u2066\u2067\u2068]/u;
const ISOLATE_CLOSE = "\u2069";

/**
 * The direction of a short text by its FIRST strong character, the rule a
 * browser applies to `dir="auto"` (Unicode's P2–P3): the first letter, or
 * left-to-right/right-to-left mark, outside an isolate decides; digits and
 * punctuation are passed over; a text with none is left to right.
 *
 * This is the rule for every text that is not an answer: a question, a
 * thread title, a source's reference, title or excerpt, the composer's
 * typed words. The web gets it from `dir="auto"` and native is given it,
 * so a mixed text such as "القرآن Al-Fatihah 1:1" runs the same way on
 * every platform (#499, stage 2 re-run finding b). An answer is long and
 * may open with a Latin citation, so it keeps the majority rule
 * (`answerDirection`).
 */
export function firstStrongDirection(text: string): 'ltr' | 'rtl' {
  let depth = 0;
  for (const char of text) {
    if (ISOLATE_OPEN.test(char)) {
      depth++;
      continue;
    }
    if (char === ISOLATE_CLOSE) {
      if (depth > 0) depth--;
      continue;
    }
    if (depth > 0) continue;
    if (char === '\u200E') return 'ltr';
    if (char === '\u200F' || char === '\u061C') return 'rtl';
    if (RTL_LETTER.test(char)) return 'rtl';
    if (LETTER_ONE.test(char)) return 'ltr';
  }
  return 'ltr';
}

/** `[1]` source markers, which are not words in any script. */
const FOOTNOTE = /\[\d{1,4}\]/g;
/** A Markdown link keeps its label; its destination is not prose. */
const LINK = /\[([^\]]*)\]\([^)]*\)/g;
/**
 * One reference in parentheses at the very end of a line — `(2:255)`,
 * `(Qur'an 23:1)`, `(البقرة: ٢٥٥)` — allowing only punctuation and
 * source markers after it.
 */
const TRAILING_REFERENCE =
  /\s*\(([^()]*)\)(?=[\s.,;:!?،؛]*(?:\[\d{1,4}\][\s.,;:!?،؛]*)*$)/u;

/**
 * A line with its trailing reference taken out, and the reference
 * itself (without its parentheses), or null when it has none. The
 * source markers after a reference stay on the line.
 */
export function splitTrailingReference(line: string): {
  line: string;
  reference: string | null;
} {
  const m = TRAILING_REFERENCE.exec(line);
  const reference = m?.[1]?.trim();
  if (!m || !reference) return { line, reference: null };
  return {
    line: line.slice(0, m.index) + line.slice(m.index + m[0].length),
    reference,
  };
}

/**
 * Is this line a passage of Arabic — a verse, a hadith's words — rather
 * than prose that happens to contain some?
 *
 * The test is strict on purpose: every letter on the line must be Arabic
 * script, ignoring source markers, Markdown punctuation and a single
 * reference in parentheses at the end. So `Allah says: قَدْ أَفْلَحَ…`
 * stays an English sentence. The cost of that strictness is only that a
 * line with a Latin gloss in it is set as prose with its Arabic inline,
 * which still reads correctly; the opposite mistake would set an English
 * lead-in right-to-left, which does not.
 */
export function isArabicPassageLine(line: string): boolean {
  const text = splitTrailingReference(line.replace(LINK, '$1'))
    .line.replace(FOOTNOTE, '');
  const letters = text.match(LETTER)?.length ?? 0;
  const arabic = text.match(ARABIC_LETTER)?.length ?? 0;
  return arabic > 0 && arabic === letters;
}

/**
 * A run of Arabic inside other text: Arabic letters, and the marks,
 * joiners, spaces and Arabic punctuation between them — but never a
 * space at either end, which belongs to the sentence around the run.
 */
const ARABIC_RUN =
  /\p{Script=Arabic}(?:[\p{Script=Arabic}\p{M}‌‍\s]*[\p{Script=Arabic}\p{M}])?/gu;

/** A text split into its Arabic and non-Arabic runs, in order. */
export function splitArabicRuns(
  text: string,
): { text: string; arabic: boolean }[] {
  const out: { text: string; arabic: boolean }[] = [];
  let at = 0;
  for (const m of text.matchAll(ARABIC_RUN)) {
    const start = m.index;
    if (start > at) out.push({ text: text.slice(at, start), arabic: false });
    out.push({ text: m[0], arabic: true });
    at = start + m[0].length;
  }
  if (at < text.length) out.push({ text: text.slice(at), arabic: false });
  return out;
}
