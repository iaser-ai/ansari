import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { createInstance } from "i18next";
import { FSI, PDI, isolate } from "./isolate";

/**
 * The i18n runtime (#499, phase 1). Runs in the node environment: the
 * runtime imports nothing native, so it must load here unchanged.
 */
describe("the runtime", () => {
  it("is ready on import: t() answers on the first call, in English", async () => {
    const { i18n, t } = await import("@/lib/i18n");
    expect(i18n.isInitialized).toBe(true);
    expect(i18n.language).toBe("en");
    expect(t("back")).toBe("Back");
    expect(t("account:signedInAs", { name: "Amina Yusuf" })).toBe("Signed in as Amina Yusuf.");
  });

  it("registers every namespace in the English resources", async () => {
    const { NAMESPACES, resources } = await import("@/lib/i18n");
    expect([...NAMESPACES].sort()).toEqual(Object.keys(resources.en).sort());
    expect(NAMESPACES[0]).toBe("common");
  });

  /**
   * The catalogue on disk is what the types are generated from; the import
   * table in `index.ts` is what runs. A namespace file missing from the table
   * would type-check and show raw keys, and a file wired to the wrong name
   * would show another namespace's words. So the directory, each file's
   * content and the table must agree.
   */
  it("registers exactly the namespace files on disk, each under its own name", async () => {
    const { resources } = await import("@/lib/i18n");
    const dir = resolve(__dirname, "../../locales/en");
    expect(catalogueDrift(dir, resources.en)).toEqual([]);
    expect(Object.keys(resources.en).length).toBeGreaterThan(5);
  });

  it("reports a file on disk that the import table leaves out, or wires wrongly", async () => {
    const { resources } = await import("@/lib/i18n");
    const dir = mkdtempSync(join(tmpdir(), "i18n-drift-"));
    try {
      for (const ns of Object.keys(resources.en)) {
        const content = ns === "auth" ? resources.en.about : resources.en[ns as "common"];
        writeFileSync(join(dir, `${ns}.json`), JSON.stringify(content));
      }
      writeFileSync(join(dir, "planted.json"), JSON.stringify({ hello: "Hello" }));
      expect(catalogueDrift(dir, resources.en)).toEqual([
        "auth: registered content differs from auth.json",
        "planted: on disk, not registered",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  /**
   * The words phase 1 moved into the catalogue, against the literals they
   * replaced: the English interface reads exactly as it did.
   */
  it("keeps the chrome words exactly as they were", async () => {
    const { t } = await import("@/lib/i18n");
    const before = {
      back: "Back",
      cancel: "Cancel",
      close: "Close",
      copy: "Copy",
      delete: "Delete",
      logIn: "Log in",
      logOut: "Log out",
      menu: "Menu",
      share: "Share",
      signUp: "Sign up",
      tryAgain: "Try again",
    } as const;
    for (const [key, literal] of Object.entries(before)) {
      expect(t(key as keyof typeof before)).toBe(literal);
    }
  });

  it("falls back to English key by key", async () => {
    const instance = createInstance();
    await instance.init({
      initAsync: false,
      lng: "fr",
      fallbackLng: "en",
      resources: {
        en: { common: { back: "Back", cancel: "Cancel" } },
        fr: { common: { back: "Retour" } },
      },
      defaultNS: "common",
    });
    expect(instance.t("back")).toBe("Retour");
    expect(instance.t("cancel")).toBe("Cancel");
  });
});

describe("isolate", () => {
  it("leaves left-to-right text in a left-to-right sentence untouched", () => {
    expect(isolate("Amina Yusuf", "ltr")).toBe("Amina Yusuf");
    expect(isolate("Surah 2:255.", "ltr")).toBe("Surah 2:255.");
  });

  it("isolates right-to-left text in a left-to-right sentence", () => {
    expect(isolate("أمينة", "ltr")).toBe(`${FSI}أمينة${PDI}`);
    expect(isolate("Notes on الصلاة", "ltr")).toBe(`${FSI}Notes on الصلاة${PDI}`);
  });

  it("isolates everything in a right-to-left sentence", () => {
    expect(isolate("My first question.", "rtl")).toBe(`${FSI}My first question.${PDI}`);
    expect(isolate("2:255", "rtl")).toBe(`${FSI}2:255${PDI}`);
  });
});

describe("Arabic (#499, phase 7)", () => {
  // A build that shows drafts registers them at boot; these read the drafts.
  beforeAll(async () => (await import("@/lib/i18n")).registerDrafts());

  it("is registered, every namespace, and the drafts' text matches the files on disk", async () => {
    const { NAMESPACES, resources } = await import("@/lib/i18n");
    expect(Object.keys(resources.ar).sort()).toEqual([...NAMESPACES].sort());
    expect(catalogueDrift(resolve(__dirname, "../../locales/ar"), resources.ar)).toEqual([]);
  });

  it.each([
    [0, "zero", "لا مزيد من المصادر الأخرى"],
    [1, "one", "عرض مصدر آخر"],
    [2, "two", "عرض مصدرين آخرين"],
    [5, "few", "عرض 5 مصادر أخرى"],
    [11, "many", "عرض 11 مصدرًا آخر"],
    [100, "other", "عرض 100 مصدر آخر"],
  ])("plural at %i takes the CLDR %s form", async (count, form, text) => {
    const { i18n } = await import("@/lib/i18n");
    expect(new Intl.PluralRules("ar").select(count)).toBe(form);
    expect(i18n.t("answer:viewMoreOther", { count, lng: "ar" })).toBe(text);
  });

  it("an English thread title in the Arabic delete label is isolated, so the sentence reads in order", async () => {
    const { i18n, isolateText } = await import("@/lib/i18n");
    await i18n.changeLanguage("ar");
    try {
      const title = "My first question.";
      const label = i18n.t("sidebar:deleteThread", { title: isolateText(title) });
      expect(label).toBe(`حذف ${FSI}My first question.${PDI}`);
    } finally {
      await i18n.changeLanguage("en");
    }
    // In English the same title is left as it was.
    expect(isolateText("My first question.")).toBe("My first question.");
  });
});

/** Where the catalogue directory and the registered resources disagree. */
function catalogueDrift(dir: string, registered: Record<string, unknown>): string[] {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".json") && !f.startsWith("_"))
    .map((f) => f.slice(0, -".json".length));
  const problems: string[] = [];
  for (const ns of [...new Set([...files, ...Object.keys(registered)])].sort()) {
    if (!files.includes(ns)) problems.push(`${ns}: registered, no file on disk`);
    else if (!(ns in registered)) problems.push(`${ns}: on disk, not registered`);
    else if (
      JSON.stringify(JSON.parse(readFileSync(join(dir, `${ns}.json`), "utf8"))) !==
      JSON.stringify(registered[ns])
    ) {
      problems.push(`${ns}: registered content differs from ${ns}.json`);
    }
  }
  return problems;
}

describe("Urdu, Tamil, Turkish, Bosnian, Indonesian and French (#499, phase 9)", () => {
  // A build that shows drafts registers them at boot; these read the drafts.
  beforeAll(async () => (await import("@/lib/i18n")).registerDrafts());

  const STAGE_3 = ["ur", "ta", "tr", "bs", "id", "fr"] as const;

  it.each(STAGE_3)("%s is registered, every namespace, and matches the files on disk", async (lang) => {
    const { NAMESPACES, resources } = await import("@/lib/i18n");
    expect(Object.keys(resources[lang]).sort()).toEqual([...NAMESPACES].sort());
    expect(catalogueDrift(resolve(__dirname, `../../locales/${lang}`), resources[lang])).toEqual([]);
  });

  it.each([
    ["bs", 1, "one", "Prikaži još 1 drugi izvor"],
    ["bs", 3, "few", "Prikaži još 3 druga izvora"],
    ["bs", 5, "other", "Prikaži još 5 drugih izvora"],
    ["bs", 21, "one", "Prikaži još 21 drugi izvor"],
    ["fr", 0, "one", "Voir 0 autre source"],
    ["fr", 2, "other", "Voir 2 autres sources"],
    ["fr", 1000000, "many", "Voir 1000000 d'autres sources"],
    ["id", 1, "other", "Lihat 1 sumber lain lagi"],
  ])("%s at %i takes the CLDR %s form", async (lang, count, form, text) => {
    const { i18n } = await import("@/lib/i18n");
    expect(new Intl.PluralRules(lang).select(count)).toBe(form);
    expect(i18n.t("answer:viewMoreOther", { count, lng: lang })).toBe(text);
  });

  it("Urdu is right to left, the other five left to right", async () => {
    const { i18n } = await import("@/lib/i18n");
    expect(STAGE_3.map((lang) => [lang, i18n.dir(lang)])).toEqual([
      ["ur", "rtl"],
      ["ta", "ltr"],
      ["tr", "ltr"],
      ["bs", "ltr"],
      ["id", "ltr"],
      ["fr", "ltr"],
    ]);
  });
});
