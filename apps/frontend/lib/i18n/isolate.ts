/**
 * Bidi isolation for text placed inside a translated sentence.
 *
 * A thread title, a question, a reference or a name keeps its own direction
 * whatever the sentence around it is written in. Without isolation an
 * English title inside an Arabic sentence (or an Arabic name inside an
 * English one) drags the neighbouring punctuation and words into its own run,
 * and the sentence reads out of order. FIRST STRONG ISOLATE (U+2068) … POP
 * DIRECTIONAL ISOLATE (U+2069) lets the inner text take its direction from
 * its own first strong character, sealed off from the sentence.
 *
 * WHEN it isolates: in a right-to-left interface, always (a number, a Latin
 * word or bare punctuation all misorder there); in a left-to-right interface,
 * only when the text carries a right-to-left letter. Left-to-right text in a
 * left-to-right sentence needs nothing, and is returned unchanged, so the
 * English interface's text is exactly what it was before #499.
 *
 * Use it for every interpolated value that comes from a person or from
 * reference data, never for the catalogue's own words.
 */
export const FSI = "\u2068";
export const PDI = "\u2069";

/** Strong right-to-left letters: Hebrew, Arabic (and its supplements and presentation forms), Syriac, Thaana, N'Ko. */
const RTL_LETTER = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC]/;

export function isolate(text: string, interfaceDir: "ltr" | "rtl"): string {
  if (interfaceDir === "ltr" && !RTL_LETTER.test(text)) return text;
  return `${FSI}${text}${PDI}`;
}
