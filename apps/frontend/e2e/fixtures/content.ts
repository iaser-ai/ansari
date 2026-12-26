import type { WireDocument } from '../../lib/api/wire-schemas';

/**
 * What the mock serves. The people and conversations are invented. The verse is
 * real, and the one the unit tests use: scripture is not something to make up.
 */

export const VERSE = {
  reference: 'Taha 20:14',
  translation: 'And establish prayer for My remembrance.',
};

const verse: WireDocument = {
  type: 'document',
  source: {
    type: 'text',
    media_type: 'text/plain',
    data: JSON.stringify({ ar: 'وَأَقِمِ ٱلصَّلَوٰةَ لِذِكْرِىٓ', en: VERSE.translation }),
  },
  title: 'Quran 20:14',
  context: 'Retrieved from the Holy Quran',
};

export interface Reply {
  /** The answer as the model writes it, its own list of citations at the end. */
  text: string;
  documents: WireDocument[];
}

export const QUESTION = 'Why do we establish prayer?';

/** An answer in two parts, so that a test can hold the stream open between them. */
export const FIRST_WORDS = 'Prayer is established so that God is remembered';
export const LAST_WORDS = 'Whoever keeps it keeps that remembrance through the day.';
export const REPLY: Reply = {
  text: `${FIRST_WORDS} [1].\n\n${LAST_WORDS}\n\n**Citations:**\n[1] Quran 20:14`,
  documents: [verse],
};

export const PERSON = {
  email: 'reader@example.com',
  password: 'an-invented-passphrase',
  firstName: 'Sample',
  lastName: 'Reader',
};

export const PAST = {
  title: 'Sample question about remembrance',
  question: 'What is prayer for, in one line?',
  /** Long enough that a phone has to scroll to its last line. */
  reply: {
    text: [
      `${FIRST_WORDS} [1].`,
      ...Array.from({ length: 12 }, (_, n) => `Sample paragraph ${n + 1}, here to give the page some length to scroll through on a phone.`),
      LAST_WORDS,
      '**Citations:**\n[1] Quran 20:14',
    ].join('\n\n'),
    documents: [verse],
  } satisfies Reply,
};
