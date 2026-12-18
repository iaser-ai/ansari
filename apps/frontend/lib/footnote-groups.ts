import type { Citation, CitationSourceType } from '@/lib/api';
import { isolateText, t } from '@/lib/i18n';

/**
 * The foot of an answer, grouped by kind of source (issue #194).
 *
 * An answer can cite fifteen sources, and one pill per line made its foot
 * longer than the answer. Grouped under a heading per kind, each pill can
 * drop what the heading already says — `Qur'an`, and a hadith's chapter,
 * which the folio still shows — and short pills can sit side by side.
 */

export interface FootnoteGroup {
  kind: FootnoteGroupKind;
  label: string;
  /** In marker order. */
  citations: Citation[];
}

/** A group's kind: the three known kinds of source, and the rest. */
export type FootnoteGroupKind = Extract<CitationSourceType, 'quran' | 'hadith' | 'scholarly'> | 'other';

const KNOWN_KINDS = ['quran', 'hadith', 'scholarly'] as const;

/** A group's heading, in the interface's language. */
export function groupLabel(kind: FootnoteGroupKind): string {
  switch (kind) {
    case 'quran':
      return t('answer:kindQuran');
    case 'hadith':
      return t('answer:kindHadith');
    case 'scholarly':
      return t('answer:kindScholarlyPlural');
    case 'other':
      return t('answer:kindOther');
  }
}

/** Qur'an, then hadith, then scholarly works; any other kind last. Empty groups are left out. */
export function groupFootnotes(citations: Citation[]): FootnoteGroup[] {
  const sorted = [...citations].sort((a, b) => a.marker - b.marker);
  const known = new Set<string>(KNOWN_KINDS);
  const groups: FootnoteGroup[] = KNOWN_KINDS.map((kind) => ({
    kind,
    label: groupLabel(kind),
    citations: sorted.filter((c) => c.sourceType === kind),
  }));
  groups.push({
    kind: 'other',
    label: groupLabel('other'),
    citations: sorted.filter((c) => !known.has(c.sourceType)),
  });
  return groups.filter((g) => g.citations.length > 0);
}

/**
 * What kind of source a citation is, as one label: the word the folio
 * heads a source with, and the word a scripture pill in an answer names
 * it by.
 */
export function sourceKindLabel(sourceType: string): string {
  switch (sourceType) {
    case 'quran':
      return t('answer:kindQuran');
    case 'hadith':
      return t('answer:kindHadith');
    case 'scholarly':
      return t('answer:kindScholarly');
    default:
      return sourceType;
  }
}

/**
 * What a pill says under its group's heading: the reference, and for a
 * hadith its grade — the first verdict, with a count of the rest.
 */
export function footnoteLabel(citation: Citation): { reference: string; detail?: string } {
  if (citation.sourceType === 'quran') {
    return { reference: withoutQuranWord(citation.reference) };
  }
  if (citation.sourceType === 'hadith' && citation.grade) {
    const detail = citation.grades
      ? t('answer:gradeMore', {
          grade: isolateText(citation.grade),
          count: citation.grades.length - 1,
        })
      : citation.grade;
    return { reference: citation.reference, detail };
  }
  return { reference: citation.reference };
}

/**
 * A Qur'an reference without its leading "Qur'an", which the group's
 * heading already says. A reference reaches here in English from the
 * stream (`Qur'an 4:103`) or in the interface's language from the
 * documents (`answer:quranReference`), so both prefixes are taken off.
 */
function withoutQuranWord(reference: string): string {
  const english = reference.replace(/^Qur['’]an\s+/, '');
  if (english !== reference) return english;
  // The words the catalogue's entry puts before the place, if any.
  const [prefix = ''] = t('answer:quranReference', { place: '\u0000' }).split('\u0000');
  return prefix.trim() !== '' && reference.startsWith(prefix)
    ? reference.slice(prefix.length)
    : reference;
}

/** How many rows of pills a group shows before it folds the rest away. */
export const FOOTNOTE_ROWS_SHOWN = 3;

/**
 * Where to fold a group of wrapped pills: the top of the first row past
 * `rows`, and how many pills sit at or below it — or null when every pill
 * fits. `tops` are the pills' measured offsets in the wrapping row; pills
 * on one line share a top (the row aligns them to its start).
 */
export function foldAt(
  tops: number[],
  rows: number = FOOTNOTE_ROWS_SHOWN,
): { top: number; hidden: number } | null {
  // Offsets from layout are fractional on some platforms; a row is the
  // same row to within a point.
  const rowTops = [...new Set(tops.map(Math.round))].sort((a, b) => a - b);
  if (rowTops.length <= rows) return null;
  const top = rowTops[rows]!;
  return { top, hidden: tops.filter((t) => Math.round(t) >= top).length };
}
