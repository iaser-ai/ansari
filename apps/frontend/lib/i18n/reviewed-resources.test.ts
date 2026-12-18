import { describe, expect, it, vi } from "vitest";

/**
 * Fix 3 of PR #509's review: a draft never reaches a reader. A build that
 * does not show drafts registers English, each offered language without
 * its pending keys, and nothing of an unoffered language; so a pending key
 * of an offered language reads in English, key by key. A build that shows
 * drafts registers every catalogue at boot.
 *
 * `offered.json` is mocked to offer French with one key pending, as the
 * first offering commit plus one later English string would leave it.
 */
vi.mock("@/locales/offered.json", () => ({
  default: { en: {}, fr: { pending: ["common:cancel"] } },
}));

describe("what is registered", () => {
  it("without drafts: an offered language's pending key falls back to English; its reviewed keys and other languages are as stated", async () => {
    const { i18n, resources } = await import("@/lib/i18n");
    // French is registered, without the pending key.
    expect(i18n.hasResourceBundle("fr", "common")).toBe(true);
    expect(i18n.getResource("fr", "common", "cancel")).toBeUndefined();
    // Arabic is not offered: nothing of it is registered.
    expect(i18n.hasResourceBundle("ar", "common")).toBe(false);

    await i18n.changeLanguage("fr");
    // The pending key reads in English…
    expect(i18n.t("cancel")).toBe("Cancel");
    // …while a key that is not pending reads in French.
    expect(i18n.t("back")).toBe(resources.fr.common.back);
    expect(i18n.t("back")).not.toBe("Back");

    // Asking for Arabic gives English: no draft text is there to show.
    await i18n.changeLanguage("ar");
    expect(i18n.t("cancel")).toBe("Cancel");
    await i18n.changeLanguage("en");
  });

  it("with drafts (registerDrafts, as boot does on a drafts build): every catalogue whole", async () => {
    vi.resetModules();
    const { i18n, registerDrafts, resources } = await import("@/lib/i18n");
    registerDrafts();
    await i18n.changeLanguage("fr");
    expect(i18n.t("cancel")).toBe(resources.fr.common.cancel);
    await i18n.changeLanguage("ar");
    expect(i18n.t("cancel")).toBe(resources.ar.common.cancel);
    await i18n.changeLanguage("en");
  });

  it("reviewedResources drops exactly the pending keys, per namespace", async () => {
    const { reviewedResources } = await import("@/lib/i18n");
    const all = {
      en: { common: { a: "A", b: "B" }, chat: { a: "A" } },
      fr: { common: { a: "a-fr", b: "b-fr" }, chat: { a: "a-fr" } },
      ar: { common: { a: "a-ar" } },
    };
    expect(reviewedResources(all, { en: {}, fr: { pending: ["common:b"] } })).toEqual({
      en: all.en,
      fr: { common: { a: "a-fr" }, chat: { a: "a-fr" } },
    });
  });
});
