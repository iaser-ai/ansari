import { afterEach, describe, expect, it } from "vitest";
import type { Citation } from "@/lib/api";
import { gradeSummary, titleWithoutGrades } from "@/lib/document-citations";
import { footnoteLabel, groupFootnotes } from "@/lib/footnote-groups";
import { i18n, t } from "@/lib/i18n";
import { FSI, PDI, isolate } from "./isolate";

/**
 * The reading and chat surfaces' catalogue entries (#499, phase 2): the
 * plurals and composite sentences that replaced strings built from
 * fragments, and the isolation of interpolated text.
 */

const cite = (
  marker: number,
  sourceType: string,
  reference: string,
  extra: Partial<Citation> = {}
): Citation => ({
  id: `c-${marker}`,
  marker,
  sourceType: sourceType as Citation["sourceType"],
  reference,
  sourceTitle: "",
  translationText: "",
  ...extra,
});

describe("plural entries, in English exactly as the strings they replaced", () => {
  it("counts the sources panel's sources: one source, two sources", () => {
    expect(t("answer:panelLabel", { excerpt: "How to pray", count: 1 })).toBe(
      "Sources for the answer beginning How to pray: 1 source"
    );
    expect(t("answer:panelLabel", { excerpt: "How to pray", count: 2 })).toBe(
      "Sources for the answer beginning How to pray: 2 sources"
    );
    expect(
      t("answer:panelAnnounce", { excerpt: "How to pray", count: 1, reference: "Qur'an 2:43" })
    ).toBe("Sources for the answer beginning How to pray. 1 source, showing Qur'an 2:43.");
    expect(
      t("answer:panelAnnounce", { excerpt: "How to pray", count: 3, reference: "Qur'an 2:43" })
    ).toBe("Sources for the answer beginning How to pray. 3 sources, showing Qur'an 2:43.");
  });

  it("says how many more pills a folded group holds", () => {
    expect(t("answer:viewMore", { count: 3 })).toBe("View 3 more");
    expect(t("answer:viewMore", { count: 1 })).toBe("View 1 more");
    expect(t("answer:viewMoreQuran", { count: 3 })).toBe("View 3 more Qur'an sources");
    expect(t("answer:viewMoreHadith", { count: 3 })).toBe("View 3 more Hadith sources");
    expect(t("answer:viewMoreScholarly", { count: 3 })).toBe("View 3 more scholarly works");
    expect(t("answer:viewMoreOther", { count: 3 })).toBe("View 3 more other sources");
  });

  // The one deliberate change to English in stage 1 (#499 review): the
  // labels that read "Other sources sources" and "Scholarly works sources",
  // and a plural noun after a count of one.
  it("names a folded group's pills in plain English, singular for one", () => {
    expect(t("answer:viewMoreQuran", { count: 1 })).toBe("View 1 more Qur'an source");
    expect(t("answer:viewMoreHadith", { count: 1 })).toBe("View 1 more Hadith source");
    expect(t("answer:viewMoreScholarly", { count: 1 })).toBe("View 1 more scholarly work");
    expect(t("answer:viewMoreOther", { count: 1 })).toBe("View 1 more other source");
    expect(t("answer:showFewerScholarly")).toBe("Show fewer scholarly works");
    expect(t("answer:showFewerOther")).toBe("Show fewer other sources");
  });

  it("summarises a hadith's grades: one verdict, or the first and a count", () => {
    expect(gradeSummary(["Sahih"])).toBe("Grade: Sahih");
    expect(gradeSummary(["Sahih", "Hasan", "Daif"])).toBe("Grade: Sahih (+2 more)");
    expect(gradeSummary([])).toBeUndefined();
  });
});

describe('isolation in "Delete {title}"', () => {
  it("leaves an English title in the English interface unchanged", () => {
    expect(t("sidebar:deleteThread", { title: isolate("Wudu steps", "ltr") })).toBe(
      "Delete Wudu steps"
    );
  });

  it("isolates an Arabic title in the English interface", () => {
    const label = t("sidebar:deleteThread", { title: isolate("الوضوء", "ltr") });
    expect(label).toBe(`Delete ${FSI}الوضوء${PDI}`);
  });

  it("isolates any title in a right-to-left interface", () => {
    const label = t("sidebar:deleteThread", { title: isolate("Wudu steps", "rtl") });
    expect(label).toBe(`Delete ${FSI}Wudu steps${PDI}`);
  });
});

/**
 * A second language, registered for these tests only: what the interface
 * builds in it must still be taken apart in it (the Qur'an word off a
 * pill, the grade summary off a folio's title), and an English reference
 * built before the change must too.
 */
describe("in another interface language", () => {
  const LANG = "zz";
  afterEach(async () => {
    await i18n.changeLanguage("en");
    i18n.removeResourceBundle(LANG, "answer");
  });

  async function useTestLanguage() {
    i18n.addResourceBundle(LANG, "answer", {
      quranReference: "QQ {{place}}",
      gradeSummary: "GG {{grade}}",
      gradeMore_one: "{{grade}} (+{{count}} mm)",
      gradeMore_other: "{{grade}} (+{{count}} mm)",
      kindQuran: "QQ",
      kindHadith: "HH",
      kindScholarlyPlural: "SS",
      kindOther: "OO",
    });
    await i18n.changeLanguage(LANG);
  }

  it("takes the translated Qur'an word, and the English one, off a pill", async () => {
    await useTestLanguage();
    expect(footnoteLabel(cite(1, "quran", "QQ Al-Fatihah 1:1")).reference).toBe("Al-Fatihah 1:1");
    expect(footnoteLabel(cite(2, "quran", "Qur'an 4:103")).reference).toBe("4:103");
  });

  it("takes the grade summary off a title, in either language", async () => {
    const english = cite(1, "hadith", "Bukhari 1", {
      sourceTitle: "Revelation · Grade: Sahih (+1 more)",
      grade: "Sahih",
      grades: ["Sahih", "Hasan"],
    });
    await useTestLanguage();
    expect(gradeSummary(["Sahih", "Hasan"])).toBe("GG Sahih (+1 mm)");
    expect(titleWithoutGrades({ ...english, sourceTitle: "Revelation · GG Sahih (+1 mm)" })).toBe(
      "Revelation"
    );
    expect(titleWithoutGrades({ ...english, sourceTitle: "GG Sahih (+1 mm)" })).toBe("");
    expect(titleWithoutGrades(english)).toBe("Revelation");
  });

  it("heads the footnote groups in the language in force", async () => {
    await useTestLanguage();
    const groups = groupFootnotes([cite(1, "quran", "QQ 1:1"), cite(2, "fatwa", "A fatwa")]);
    expect(groups.map((g) => g.label)).toEqual(["QQ", "OO"]);
  });
});
