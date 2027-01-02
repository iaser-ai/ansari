/**
 * Footnote markers left in a translation's text (issue #506).
 *
 * Some Qur'an translations reach the app with their print edition's footnote
 * marks still in them, as quran.com writes them: `Lord<sup foot_note=154319>1</sup>
 * of the worlds`, or `<sup foot_note="176997">1</sup>`. The search service may
 * space them out: `Qur’ân. <sup foot_note=154649> 1 </sup>`. The note itself is
 * never served, so the number points at nothing and the whole mark is removed,
 * with the space it leaves behind.
 *
 * Only this exact mark is matched, so a `<` or `>` that belongs to the text,
 * and any other tag, stays as it is.
 */
const MARK = '<sup[ \\t]+foot_note=(?:\\d+|"\\d+"|\'\\d+\')[ \\t]*>[ \\t]*\\d+[ \\t]*</sup>';
const SPACE = '[ \\t\\u00a0]';

/**
 * One mark, or several in a row, with the space around them. The space before
 * is taken only from where its run starts: begun again from each space in turn,
 * a long run is read once per space.
 */
export const MARKS = new RegExp(
  `(?:(?<!${SPACE})${SPACE}+)?${MARK}(?:${SPACE}*${MARK})*(${SPACE}*)`,
  'gi',
);

const OPENING = /[([{“‘«]$/;
/** Punctuation that sits against the word before; a straight `"` does when no word follows it. */
const CLOSING = /^(?:[,.;:!?)\]}”’»،؛؟]|"(?![\p{L}\p{N}]))/u;
const WORD_START = /^"?[\p{L}\p{N}([{“‘«]/u;

export function stripTranslationNotes(text: string): string {
  return text.replace(
    MARKS,
    (match: string, after: string, offset: number, whole: string) => {
      const head = whole.slice(0, offset);
      const tail = whole.slice(offset + match.length);
      if (head === '' || /[\n\r]$/.test(head) || OPENING.test(head)) return '';
      if (tail === '' || /^[\n\r]/.test(tail) || CLOSING.test(tail)) return '';
      // Text set tight against the mark (a closing `*`, say) stays tight; a
      // word does not, or it would run into the one before.
      return after !== '' || WORD_START.test(tail) ? ' ' : '';
    },
  );
}

/**
 * A mark still being written at the end of a stream: `<su`, `<sup foot_note=15`,
 * `<sup foot_note=154649> 1 </s`. Held back until it is complete, or turns out
 * to be something else. Like `MARKS`, it reads a run of spaces once.
 */
export const PENDING_MARK =
  /(?:(?<![ \t\u00a0])[ \t\u00a0]+)?<(?:s(?:u(?:p(?:[ \t]+(?:f[a-z_]*(?:=["']?\d*["']?[ \t]*(?:>[ \t]*(?:\d+[ \t]*)?(?:<(?:\/(?:s(?:u(?:p)?)?)?)?)?)?)?)?)?)?)?)?$/i;

export function holdPendingNote(raw: string): string {
  return raw.replace(PENDING_MARK, '');
}
