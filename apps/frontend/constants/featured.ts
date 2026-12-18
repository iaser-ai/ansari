/**
 * Recently featured — the podcasts, talks, papers and writing about
 * Ansari, kept as a plain list so adding one is a single entry here.
 *
 * Deliberately local and static. There is no feed to scrape and no API
 * to call: a press list changes a few times a year, and a page that
 * fetches one at runtime can only be slower and less certain than a
 * page that already knows.
 *
 * Everything here was opened and read before it was listed. Searching
 * for "Ansari" turns up a great many people and one same-named podcast
 * that have nothing to do with this project, so the bar for an entry is
 * that the item itself is about Ansari or about the person who builds
 * it. Two candidates were dropped against that bar:
 *
 *  - The AI Conference's speaker page for Waleed Kadous: a 2023 talk on
 *    running LLMs in production at Anyscale, his day job. Nothing to do
 *    with Ansari.
 *  - The IMAN 2023 day-one recording on YouTube: five and three quarter
 *    hours of unlisted conference video with no way to reach the Ansari
 *    talk inside it. The slides from that same talk are listed instead.
 *
 * Kept newest first, which is the order the page reads them in.
 */
import { t } from '@/lib/i18n';

export interface FeaturedItem {
  /** As the piece calls itself, never translated (#499). */
  readonly title: string;
  /**
   * Where it appeared, and what kind of thing it is. The kind is
   * carried by these words alone — no badges, no labels, no tags.
   * Read from the catalogue in the language in force.
   */
  readonly venue: string;
  /** One human line on what is actually in it, from the catalogue. */
  readonly description: string;
  /** ISO `YYYY-MM-DD`. The page shows the month and the year. */
  readonly date: string;
  readonly href: string;
}

export const FEATURED: readonly FeaturedItem[] = [
  {
    title: 'The New AI Empires',
    get venue() {
      return t('about:featuredEmpiresVenue');
    },
    get description() {
      return t('about:featuredEmpiresDescription');
    },
    date: '2026-07-17',
    href: 'https://www.youtube.com/watch?v=4tHAm2o1Uyg',
  },
  {
    title: 'Ansari: A Retrieval-Grounded Islamic AI Assistant',
    get venue() {
      return t('about:featuredPaperVenue');
    },
    get description() {
      return t('about:featuredPaperDescription');
    },
    date: '2026-06-30',
    href: 'https://arxiv.org/abs/2608.20390',
  },
  {
    title: 'Islam and AI',
    get venue() {
      return t('about:featuredBeliefVenue');
    },
    get description() {
      return t('about:featuredBeliefDescription');
    },
    date: '2026-06-26',
    href: 'https://www.timesofisrael.com/spotlight/islam-and-ai-w-waleed-kadous',
  },
  {
    title: 'How Islam Helps Us Think and Work in the Age of AI',
    get venue() {
      return t('about:featuredProductiveVenue');
    },
    get description() {
      return t('about:featuredProductiveDescription');
    },
    date: '2026-05-04',
    href: 'https://productivemuslim.com/age-of-ai/',
  },
  {
    title: 'Faith and Algorithms',
    get venue() {
      return t('about:featuredFaithVenue');
    },
    get description() {
      return t('about:featuredFaithDescription');
    },
    date: '2025-12-30',
    href: 'https://muslimmatters.org/2025/12/30/can-you-fatwah-shop-with-ai/',
  },
  {
    title: 'Lessons learned building a practical AI assistant',
    get venue() {
      return t('about:featuredLessonsVenue');
    },
    get description() {
      return t('about:featuredLessonsDescription');
    },
    date: '2024-02-29',
    href: 'https://waleedk.medium.com/what-ive-learned-building-a-real-ai-assistant-5d520b0e6a46',
  },
  {
    title: 'Ansari: Practical experiences with an LLM-based Islamic Assistant',
    get venue() {
      return t('about:featuredImanVenue');
    },
    get description() {
      return t('about:featuredImanDescription');
    },
    date: '2023-12-04',
    href: 'https://www.slideshare.net/slideshow/ansari-practical-experiences-with-an-llmbased-islamic-assistant/264284588',
  },
];

/** The month names, read in the language in force; one literal key each so `tsc` checks them. */
const MONTHS: readonly (() => string)[] = [
  () => t('about:month01'),
  () => t('about:month02'),
  () => t('about:month03'),
  () => t('about:month04'),
  () => t('about:month05'),
  () => t('about:month06'),
  () => t('about:month07'),
  () => t('about:month08'),
  () => t('about:month09'),
  () => t('about:month10'),
  () => t('about:month11'),
  () => t('about:month12'),
];

/**
 * The month and year, read straight off the ISO string rather than
 * through `Date`: a bare `YYYY-MM-DD` is parsed as UTC and printed in
 * the reader's zone, which quietly moves a first-of-the-month entry
 * into the month before.
 */
export function featuredMonth(date: string): string {
  const [year = '', month] = date.split('-');
  const name = MONTHS[Number(month) - 1];
  return name ? t('about:monthYear', { month: name(), year }) : year;
}

/** The year alone, for the column an entry hangs from. */
export function featuredYear(date: string): string {
  return date.slice(0, 4);
}
