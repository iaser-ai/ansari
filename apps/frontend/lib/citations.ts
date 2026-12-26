import { holdPendingNote, stripTranslationNotes } from '@/lib/translation-notes';

/**
 * Citation-shaped text with nothing behind it.
 *
 * When an answer has no source documents (no tool ran, the `/documents`
 * request failed, or an apps/api without spec 168), the model has still
 * written its own
 * `[1]` markers and, often, a trailing list of sources ("Citations:",
 * "References:" or "Sources:"). With no sources to open, those read as raw
 * scaffolding: brackets that go nowhere and a list the answer's own footnotes
 * (when there are any) would duplicate. So an answer with no citations
 * attached is shown without them.
 *
 * Display only — the stored content is untouched. The caller decides when it
 * applies: an answer with no real documents (spec 168) and no sample. An
 * answer that HAS documents goes through `lib/document-citations.ts` instead,
 * which keeps each marker it can tie to a real source; the khushu' sample
 * keeps its hand-matched markers.
 */

/** What the model titles its trailing source list (issue #160). */
const HEADING_WORDS = ['citations', 'references', 'sources'];

/**
 * A line that is nothing but one of those words — plain, bold, or an ATX
 * heading, with or without a colon, any case. Anchored to its own line, so
 * prose that merely mentions "sources:", or a "Sources of Islamic law"
 * heading, stays. No two runs of spaces can share the same spaces, so a
 * line padded with them does not multiply the backtracking.
 */
const HEADING_LINE = new RegExp(
  `^[ \\t]*(?:#{1,6}[ \\t]*)?(?:(?:\\*\\*|__)[ \\t]*)?(?:${HEADING_WORDS.join('|')})[ \\t]*(?::[ \\t]*)?(?:(?:\\*\\*|__)[ \\t]*)?(?::[ \\t]*)?$`,
  'gim',
);

/** A line that starts a list entry: `[1] …`, `1. …`, `1) …`, bold or bulleted. */
export const ENTRY_START =
  /^[ \t]*(?:[-*][ \t]+)?(?:\*\*|__)?(?:\[(\d{1,4})\]|(\d{1,4})[.)])(?:\*\*|__)?[ \t]*(.*)$/;

/** The line under an entry that carries its text: `Arabic: …`, `English: …`. */
const ENTRY_TEXT = /^(?:[-*][ \t]+)?(?:\*\*|__)?(?:arabic|english)\b/i;

/** A title inside the answer: an ATX heading, or a line that is only bold text. */
const TITLE = /^(?:#{1,6}[ \t]|(?:\*\*|__)[^*_]+(?:\*\*|__)[ \t]*:?[ \t]*$)/;

/** The beginning of an entry or of its text line, while it is still streaming. */
const PENDING_ENTRY =
  /^(?:[-*][ \t]*)?[*_]{0,2}(?:\[\d{0,4}|\d{1,4}|a(?:r(?:a(?:b(?:i)?)?)?)?|e(?:n(?:g(?:l(?:i(?:s)?)?)?)?)?)?$/i;

/**
 * Whether the text under a heading is the model's source list: numbered
 * entries and the lines that belong to them, and nothing else to the end of
 * the answer. "Sources" and "References" are also ordinary section titles, so
 * prose, a bulleted list or a later section means the text is the answer's own.
 *
 * A line belongs to the entry above it when it is indented, carries the
 * entry's Arabic or English text, or follows with no blank line between. An
 * empty section is a list with nothing in it. While streaming, a last line
 * that may still become an entry gets the benefit of the doubt.
 */
function isSourceList(section: string, streaming: boolean): boolean {
  const lines = section.split('\n');
  let inEntry = false; // false before the first entry and after a blank line
  let entries = 0;
  for (const [i, line] of lines.entries()) {
    const unfinished = streaming && i === lines.length - 1;
    if (line.trim() === '') {
      inEntry = false;
    } else if (ENTRY_START.test(line)) {
      inEntry = true;
      entries += 1;
    } else if (unfinished && PENDING_ENTRY.test(line.trimStart())) {
      return true;
    } else if (entries === 0) {
      return false;
    } else if (/^[ \t]/.test(line) || ENTRY_TEXT.test(line)) {
      inEntry = true;
    } else if (!inEntry || (TITLE.test(line) && !unfinished)) {
      return false;
    }
  }
  return true;
}

/**
 * Where the model's source list starts, or null. The list closes the answer,
 * so only the LAST such heading can open it, and only when a source list is
 * what follows (`isSourceList`); any other heading of that shape is part of
 * the answer itself.
 */
export function citationsSectionStart(content: string, streaming = false): number | null {
  let last: RegExpExecArray | null = null;
  for (const match of content.matchAll(HEADING_LINE)) last = match;
  if (last === null) return null;
  const section = content.slice(last.index + last[0].length);
  return isSourceList(section, streaming) ? last.index : null;
}

/** A bare `[N]` marker, with the space before it, so no gap is left. */
const MARKER = / ?\[\d+\]/g;

export function stripUnbackedCitations(content: string, streaming = false): string {
  const start = citationsSectionStart(content, streaming);
  const body = start === null ? content : content.slice(0, start).trimEnd();
  return stripInlineCitationMetadata(body).replace(MARKER, '');
}

/**
 * A Kalimat hadith id as the model writes it: `LK id 1_77_43_5861`. Real ids
 * carry a `-1` segment for books without sub-chapters (`4_37_-1_4298`), so
 * `-` is part of the token. The literal "LK id" is what makes it specific:
 * prose about hadith numbering never says it.
 */
export const LK_ID = /\bLK id[ \t]*:?[ \t]*([A-Za-z0-9_-]+)/i;

const ID = LK_ID.source.replace('(', '(?:');
const SEP = '[ \\t]*[,;][ \\t]*';

/** `(LK id …)` or `[LK id …, LK id …]` — the whole bracket goes. */
const LK_ID_BRACKETED = new RegExp(
  `[ \\t]*[(\\[][ \\t]*${ID}(?:${SEP}${ID})*[ \\t]*[)\\]]`,
  'gi',
);

/**
 * An id left anywhere else, with the separator that tied it to its
 * neighbours: `(Bukhari, LK id …)` and `(LK id …, Bukhari)` both keep
 * `(Bukhari)`; `Bukhari — LK id …` keeps `Bukhari`.
 */
const LK_ID_LOOSE = new RegExp(
  `[ \\t]*[,;—–][ \\t]*${ID}|(?<=[(\\[])[ \\t]*${ID}${SEP}|[ \\t]*${ID}`,
  'gi',
);

/**
 * Citation metadata the model wrote into the answer itself.
 *
 * The model is meant to cite with `[N]` and put each source's id in the
 * trailing source list, which is cut before display. Sometimes it also
 * writes the id into the prose — `"…" (LK id 1_77_43_5861) [1]` — where it is
 * an internal key, meaningless to a reader (issue #251). Every answer goes
 * through this, sources or not: the sources' own pills already say what the
 * id would.
 *
 * Only the LK id: a volume/page reference (`Tafsir, Volume 3, Page 45`) is a
 * human-readable citation, not an internal key, and stays.
 *
 * A translation's footnote marks, if the model quoted them, go too
 * (`lib/translation-notes.ts`).
 */
export function stripInlineCitationMetadata(body: string): string {
  return stripTranslationNotes(body).replace(LK_ID_BRACKETED, '').replace(LK_ID_LOOSE, '');
}

/**
 * The stream's unfinished tail, held back until it is known.
 *
 * Mid-stream, the text can end halfway through a marker (`…nisab [1`), a
 * heading (`**Citat`) or an LK id (`(LK id 1_77`). Neither matches yet, so each would flash on screen for
 * a frame before the next chunk completes it and it is stripped. The tail is
 * withheld instead: a trailing `[`/`[N` with no close, a last line that so
 * far reads as the start of a source-list heading, such a heading until what
 * follows it shows whether it opens a source list, a translation's footnote mark
 * (`lib/translation-notes.ts`), or a trailing `L`/`LK id …`
 * (held off the raw text, so its bracket is held with it). Anything that turns out to
 * be ordinary prose is shown a chunk later. Streaming only — a persisted
 * answer is complete, with no tail to wait on.
 */
const PENDING_MARKER = / ?\[\d*$/;
/** An id still being written: `(LK id 1_77`, `(LK`, or one that may yet close. */
const PENDING_LK_ID =
  /[ \t]*(?:[(\[,;—–][ \t]*)?\bL(?:K(?:[ \t]+(?:i(?:d(?:[ \t]*:?[ \t]*[A-Za-z0-9_-]*)?)?)?)?)?$/i;
/** Every beginning of a heading word, whole words included: `c`, `ci`, … */
const HEADING_PREFIXES = HEADING_WORDS.flatMap((word) =>
  Array.from(word, (_, i) => word.slice(0, i + 1)),
).join('|');
const PENDING_HEADING = new RegExp(
  `(^|\\n)[ \\t]*(?:#{1,6}[ \\t]*)?(?:[*_]{1,2}[ \\t]*)?(?:(?:${HEADING_PREFIXES})[ \\t]*)?(?::[ \\t]*)?(?:[*_]{1,2}[ \\t]*)?:?$`,
  'i',
);

export function stripStreamingCitations(raw: string): string {
  return stripUnbackedCitations(holdPendingNote(raw).replace(PENDING_LK_ID, ''), true)
    .replace(PENDING_MARKER, '')
    .replace(PENDING_HEADING, '$1')
    .trimEnd();
}
