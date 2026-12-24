# bugfix-506: raw `<sup foot_note=…>` in a source card

## Investigate

- **Recorded document.** The PR #502 screenshots show the card: Qur'an 15:87, "…and the Grand Qur'ân. <sup foot_note=154649> 1 </sup>". Nothing in the repository writes the tag. quran.com's public data has the same id on the same verse in the Al-Hilali & Khan translation, as `Qur'ân.<sup foot_note=154649>1</sup>`. So the tag comes with the source text, and the search provider adds spaces around it.
- **Which translations.** Of eight English translations read whole from quran.com: Al-Hilali & Khan (718 verses, 759 notes), Saheeh International (1612, 1903), Maududi (3961, 5921, attribute quoted: `foot_note="176997"`), Abdel Haleem (1, 1). Pickthall, Yusuf Ali and Usmani: none. Every note is a plain number; no other tag and no HTML entity occurs in any of them.
- **On staging.** 14 guest questions through the staging site returned 117 documents (57 Qur'an, 25 hadith, 35 tafsir). None held `<`, `>` or `&`. Verses come in a mix of translations, mostly one without notes, so the tag is uncommon. The original question asked again returned other verses, so the raw bytes of the recorded document were not captured; the screenshot is the evidence for its spacing.
- **Cause.** `toCitationFields` (`lib/document-citations.ts`) hands the served text to the card unchanged, and the card sets it in a `<Text>`, which prints markup as text.
- **Other places.** The shared-conversation page uses the same mapping, so it shows the same card. Copied and shared text lists references only, not translations, but carries the answer's prose. The prose would print the tag if the model quoted it; not seen in 14 answers.
- **Matching.** An answer's citations are matched on title, verse, LK id and volume/page, never on the document's text.
