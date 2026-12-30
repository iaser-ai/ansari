/**
 * What Mistral is told beside the shared facilitator prompt (#611).
 *
 * Why: over 7,070 multiple-choice questions Mistral answered 76% without a search,
 * Hydrogen 38%. Asked which collection a hadith is from, Mistral searched on 22% of
 * the questions; the two answers differed on 84, and by the published scores Hydrogen
 * was right on every one.
 * The last line: where no record of a hadith was found, Mistral called it weak in 31 of
 * 107 grading answers, and Hydrogen agreed with one of them. On test: it stays only if
 * it passes its marks.
 * The counts are in codev/experiments/611-mistral-vs-hydrogen/notes.md.
 *
 * Added only to calls that offer tools. The closing call must not carry it: Mistral
 * calls tools there that it was not offered, which fails the request (#605).
 */
export const MISTRAL_SEARCH_RULES = `SEARCH BEFORE YOU ANSWER:
- When the question gives you a Quran verse, a hadith or another Islamic text, or part of one, and asks you to identify it, say where it comes from, place it in a book or chapter, complete it or grade it, search for that text before you answer, even when you are sure you know it.
- Search with the words of the text itself, in the language it is given in.
- An instruction about the form or length of the answer changes what you write, not whether you search.
- A search that does not find a text shows only that it was not found; it does not show that the text is weak.`;
