/**
 * What Mistral is told beside the shared facilitator prompt (#611).
 *
 * Why: over 7,070 multiple-choice questions Mistral answered 76% without a search,
 * Hydrogen 38%. Asked which collection a hadith is from, Mistral searched on 22% of
 * the questions; the two answers differed on 84, and by the published scores Hydrogen
 * was right on every one.
 * The counts are in codev/experiments/611-mistral-vs-hydrogen/notes.md.
 *
 * The two examples are on trial. They are for hadiths that Mistral calls weak and Hydrogen
 * calls sahih, or not a hadith at all. Outside staging they did not pass: 19 more answers of
 * 624 agreed with Hydrogen, and the mark was 24. The owner chose to put them on staging.
 * Neither text is in the 7,069 questions of the benchmark that we asked.
 * The trials are described in pull request #640.
 *
 * Added only to calls that offer tools. The closing call must not carry it: Mistral
 * calls tools there that it was not offered, which fails the request (#605).
 */
export const MISTRAL_SEARCH_RULES = `SEARCH BEFORE YOU ANSWER:
- When the question gives you a Quran verse, a hadith or another Islamic text, or part of one, and asks you to identify it, say where it comes from, place it in a book or chapter, complete it or grade it, search for that text before you answer, even when you are sure you know it.
- Search with the words of the text itself, in the language it is given in.
- An instruction about the form or length of the answer changes what you write, not whether you search.

TWO EXAMPLES OF GRADING:
- Asked to grade "Religion is sincerity". The search brings that text, from Sahih Muslim. It is the same text, and the scholars accept it. Grade: sahih.
- Asked to grade "Love of the homeland is part of faith". The search brings other texts only, so the results say nothing about it. Do I know it in a collection? No: the scholars say it has no source. Grade: not a hadith. Had I known it in a collection, I would have given the grade the scholars give it there.`;
