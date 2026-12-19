import { describe, expect, it, vi } from "vitest";
import { createInstance } from "i18next";
import "./plural-polyfill";

/**
 * Hermes may not provide Intl.PluralRules (#499). This file removes the
 * engine's own before ANY import runs (`vi.hoisted` is lifted above the
 * imports), as on an engine without it, so the polyfill module is evaluated against that state; then counts
 * must still pick the right plural form, in English (two categories) and in
 * Arabic (six). It is a file of its own because a module, once evaluated, is
 * not evaluated again by a later import.
 */
const native = vi.hoisted(() => {
  const own = Intl.PluralRules;
  // @ts-expect-error: removing the engine's PluralRules, as on an engine without it.
  delete Intl.PluralRules;
  return own;
});

describe("plural rules with no native Intl.PluralRules", () => {
  it("were missing before the polyfill ran, and are installed by it", () => {
    expect(typeof native).toBe("function");
    expect(typeof Intl.PluralRules).toBe("function");
    expect(Intl.PluralRules).not.toBe(native);
  });

  it("pick the right form in English and in Arabic", async () => {
    const instance = createInstance();
    await instance.init({
      initAsync: false,
      lng: "en",
      resources: {
        en: { t: { n_one: "{{count}} source", n_other: "{{count}} sources" } },
        ar: {
          t: {
            n_zero: "zero",
            n_one: "one",
            n_two: "two",
            n_few: "few",
            n_many: "many",
            n_other: "other",
          },
        },
      },
      defaultNS: "t",
    });
    // A fixture instance with keys of its own: untyped, so the app's typed keys don't apply.
    type Loose = (key: string, options: { count: number }) => string;
    const en = instance.t as unknown as Loose;
    expect([0, 1, 2, 5].map((count) => en("n", { count }))).toEqual([
      "0 sources",
      "1 source",
      "2 sources",
      "5 sources",
    ]);
    const ar = instance.getFixedT("ar") as unknown as Loose;
    expect([0, 1, 2, 5, 11, 100].map((count) => ar("n", { count }))).toEqual([
      "zero",
      "one",
      "two",
      "few",
      "many",
      "other",
    ]);
  });
});
