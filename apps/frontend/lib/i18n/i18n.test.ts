import { describe, expect, it } from "vitest";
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
