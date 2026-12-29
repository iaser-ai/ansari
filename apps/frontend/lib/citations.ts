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
  `^[ \\t]*(?:#{1,6}[ \\t]*)?(?:(?:\\*\\*|__)[ \\t]*)?(${HEADING_WORDS.join('|')})[ \\t]*(?::[ \\t]*)?(?:(?:\\*\\*|__)[ \\t]*)?(?::[ \\t]*)?$`,
  'gim',
);

/**
 * What opens a list titled "Citations": a `[N]`, `N.` or `N)` entry, the forms
 * `parseCitationEntries` reads, bold or bulleted at most.
 */
const CITATIONS_OPENING = /^\s*(?:[-*][ \t]+)?(?:\*\*|__)?(?:\[\d{1,4}\]|\d{1,4}[.)])/;

/** What opens one titled "References" or "Sources": `[N]` only, and not a link's label. */
const TITLED_OPENING = /^\s*(?:[-*][ \t]+)?(?:\*\*|__)?\[\d{1,4}\](?!\()/;

/** Nothing under the heading yet, or (streaming) an entry only half written. */
const NOTHING = /^\s*$/;
const PENDING_OPENING = /^\s*(?:[-*][ \t]*)?[*_]{0,2}(?:\[\d{0,4}|\d{1,4})?$/;

/**
 * Where the model's source list starts, or null: the FIRST such heading with an
 * entry as the first thing under it. The list closes the answer, so all that
 * follows the heading goes with it. With anything else under it, the heading is
 * part of the answer itself and is passed over. First, because the answer's
 * markers are numbered against its first list: read from a second one, they
 * would open the wrong sources.
 *
 * What counts as an entry depends on the word, because the risk does:
 * "Citations" is rare as a real section title, "References" and "Sources" are
 * common ones, whose own content may well be a `1.` list.
 *
 * With no such list, a heading that has nothing under it opens an empty one.
 * While streaming that also holds the heading back until its first line tells.
 */
export function citationsSectionStart(content: string, streaming = false): number | null {
  const empty = streaming ? PENDING_OPENING : NOTHING;
  let open: number | null = null;
  for (const match of content.matchAll(HEADING_LINE)) {
    const under = content.slice(match.index + match[0].length);
    const opening = match[1]!.toLowerCase() === 'citations' ? CITATIONS_OPENING : TITLED_OPENING;
    if (opening.test(under)) return match.index;
    if (empty.test(under)) open = match.index;
  }
  return open;
}

/** A bare `[N]` marker (not a link's label), with the space before it, so no gap is left. */
const MARKER = / ?\[\d+\](?!\()/g;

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
export const LK_ID = /\bLK id[ \t]*(?::[ \t]*)?([A-Za-z0-9_-]+)/i;

const ID = LK_ID.source.replace('([', '(?:[');
const SEP = '[ \\t]*[,;][ \\t]*';
/**
 * The space before a match, taken only from where its run starts. A pattern
 * that opens with `[ \t]*` begins again from each space in turn, and so reads a
 * long run once per space; the streaming answer is read on every update.
 */
const LEAD = '(?:(?<![ \\t])[ \\t]+)?';

/** `(LK id …)` or `[LK id …, LK id …]` — the whole bracket goes. */
export const LK_ID_BRACKETED = new RegExp(
  `${LEAD}[(\\[][ \\t]*${ID}(?:${SEP}${ID})*[ \\t]*[)\\]]`,
  'gi',
);

/**
 * An id left anywhere else, with the separator that tied it to its
 * neighbours: `(Bukhari, LK id …)` and `(LK id …, Bukhari)` both keep
 * `(Bukhari)`; `Bukhari — LK id …` keeps `Bukhari`.
 */
export const LK_ID_LOOSE = new RegExp(
  `${LEAD}[,;—–][ \\t]*${ID}|(?<=[(\\[])[ \\t]*${ID}${SEP}|${LEAD}${ID}`,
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
export const PENDING_LK_ID =
  /(?:(?<![ \t])[ \t]+)?(?:[(\[,;—–][ \t]*)?\bL(?:K(?:[ \t]+(?:i(?:d(?:[ \t]*(?::[ \t]*)?[A-Za-z0-9_-]*)?)?)?)?)?$/i;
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
