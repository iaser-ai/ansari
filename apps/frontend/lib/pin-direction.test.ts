import { afterEach, describe, expect, it, vi } from "vitest";

const os = vi.hoisted(() => ({ value: "web", rtl: false }));
vi.mock("react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native")>();
  return {
    ...actual,
    I18nManager: {
      ...actual.I18nManager,
      get isRTL() {
        return os.rtl;
      },
    },
    Platform: {
      ...actual.Platform,
      get OS() {
        return os.value;
      },
    },
  };
});

import {
  pinDirection,
  pinFieldDirection,
  pinTextDirection,
  runsAgainst,
} from "@/lib/pin-direction";

afterEach(() => {
  os.value = "web";
  os.rtl = false;
});

const ARABIC_QUESTION = "ما حكم صلاة الجماعة؟";
const ENGLISH_QUESTION = "What is the ruling on congregational prayer?";

describe("pinDirection (#228, moved for #499)", () => {
  it("pins the web by its dir attribute", () => {
    expect(pinDirection("rtl")).toEqual({ props: { dir: "rtl" }, style: null, mark: null });
  });

  it("pins iOS by writingDirection", () => {
    os.value = "ios";
    expect(pinDirection("rtl")).toEqual({
      props: {},
      style: { writingDirection: "rtl" },
      mark: null,
    });
  });

  it("pins Android by a leading directional mark", () => {
    os.value = "android";
    expect(pinDirection("rtl").mark).toBe("\u200F");
    expect(pinDirection("ltr").mark).toBe("\u200E");
    expect(pinDirection("ltr").style).toBeNull();
  });
});

describe("pinTextDirection: the reader's own words (#499 phase 6)", () => {
  it("leaves the web to resolve the direction from the text", () => {
    expect(pinTextDirection(ARABIC_QUESTION)).toEqual({
      props: { dir: "auto" },
      style: null,
      mark: null,
    });
    expect(pinTextDirection(ENGLISH_QUESTION).props).toEqual({ dir: "auto" });
  });

  it("gives iOS the text's own direction", () => {
    os.value = "ios";
    expect(pinTextDirection(ARABIC_QUESTION).style).toMatchObject({ writingDirection: "rtl" });
    expect(pinTextDirection(ENGLISH_QUESTION).style).toEqual({ writingDirection: "ltr" });
  });

  it("opens the text with its own direction's mark on Android", () => {
    os.value = "android";
    expect(pinTextDirection(ARABIC_QUESTION).mark).toBe("\u200F");
    expect(pinTextDirection(ENGLISH_QUESTION).mark).toBe("\u200E");
  });
});

describe("pinTextDirection: alignment by the text's own script (#499 stage 2, finding 6)", () => {
  // React Native swaps 'left' and 'right' under RTL, so 'right' is the
  // interface's end on native: the start of a text in the other script.
  it("aligns a text in the interface's own script by default", () => {
    os.value = "ios";
    expect(pinTextDirection(ENGLISH_QUESTION).style).not.toHaveProperty("textAlign");
    os.rtl = true;
    expect(pinTextDirection(ARABIC_QUESTION).style).not.toHaveProperty("textAlign");
  });

  it("aligns a text against the interface to the interface's end, on iOS and Android", () => {
    for (const platform of ["ios", "android"]) {
      os.value = platform;
      os.rtl = true;
      expect(pinTextDirection(ENGLISH_QUESTION).style).toMatchObject({ textAlign: "right" });
      os.rtl = false;
      expect(pinTextDirection(ARABIC_QUESTION).style).toMatchObject({ textAlign: "right" });
    }
  });

  it("leaves the web's alignment to dir=auto", () => {
    os.rtl = true;
    expect(pinTextDirection(ENGLISH_QUESTION).style).toBeNull();
  });

  it("says which texts run against the interface", () => {
    expect(runsAgainst(ENGLISH_QUESTION, "rtl")).toBe(true);
    expect(runsAgainst(ARABIC_QUESTION, "rtl")).toBe(false);
    expect(runsAgainst(ARABIC_QUESTION, "ltr")).toBe(true);
    expect(runsAgainst(ENGLISH_QUESTION, "ltr")).toBe(false);
  });
});

describe("pinFieldDirection: the composer (#499 stage 2, finding 2)", () => {
  it("runs an empty field with the interface, on the web and iOS", () => {
    expect(pinFieldDirection("", "rtl")).toEqual({ props: { dir: "rtl" }, style: null });
    expect(pinFieldDirection("  ", "ltr").props).toEqual({ dir: "ltr" });
    os.value = "ios";
    expect(pinFieldDirection("", "rtl").style).toEqual({
      writingDirection: "rtl",
      textAlign: "right",
    });
  });

  it("runs typed words by their own script, whatever the interface", () => {
    expect(pinFieldDirection(ENGLISH_QUESTION, "rtl").props).toEqual({ dir: "ltr" });
    expect(pinFieldDirection(ARABIC_QUESTION, "ltr").props).toEqual({ dir: "rtl" });
    os.value = "ios";
    expect(pinFieldDirection(ENGLISH_QUESTION, "rtl").style).toEqual({
      writingDirection: "ltr",
      textAlign: "left",
    });
    expect(pinFieldDirection(ARABIC_QUESTION, "ltr").style).toEqual({
      writingDirection: "rtl",
      textAlign: "right",
    });
  });

  it("tells Android's EditText its physical side too: a password field is otherwise left to right whatever the layout (#509 device run)", () => {
    os.value = "android";
    expect(pinFieldDirection("", "rtl")).toEqual({ props: {}, style: { textAlign: "right" } });
    expect(pinFieldDirection("", "ltr")).toEqual({ props: {}, style: { textAlign: "left" } });
    expect(pinFieldDirection("secret123", "rtl").style).toEqual({ textAlign: "left" });
    expect(pinFieldDirection(ARABIC_QUESTION, "ltr").style).toEqual({ textAlign: "right" });
  });
});

describe("mixed scripts: the first strong character decides, on every platform (#499, stage 2 re-run finding b)", () => {
  const REFERENCE = "القرآن Al-Fatihah 1:1";

  it("the source reference the Mac saw starts with Arabic, so it reads and aligns right to left in the Arabic interface", () => {
    os.rtl = true;
    os.value = "ios";
    // Mostly Latin letters, but the web's dir="auto" reads the first: Arabic.
    expect(pinTextDirection(REFERENCE).style).toEqual({ writingDirection: "rtl" });
    os.value = "android";
    expect(pinTextDirection(REFERENCE)).toEqual({ props: {}, style: null, mark: "\u200F" });
    expect(runsAgainst(REFERENCE, "rtl")).toBe(false);
  });

  it("the same reference in the English interface runs against it, and aligns at the right", () => {
    os.value = "ios";
    expect(pinTextDirection(REFERENCE).style).toEqual({ writingDirection: "rtl", textAlign: "right" });
    expect(runsAgainst(REFERENCE, "ltr")).toBe(true);
  });

  it("a Latin reference holding Arabic starts left to right", () => {
    os.value = "ios";
    os.rtl = true;
    expect(pinTextDirection("Al-Fatihah 1:1 الفاتحة").style).toMatchObject({ writingDirection: "ltr", textAlign: "right" });
  });

  it("the web leaves it to dir=auto, which applies the same rule", () => {
    expect(pinTextDirection(REFERENCE).props).toEqual({ dir: "auto" });
  });

  it("the composer takes the same rule for typed words", () => {
    expect(pinFieldDirection(REFERENCE, "ltr").props).toEqual({ dir: "rtl" });
    expect(pinFieldDirection("Al-Fatihah الفاتحة الفاتحة", "rtl").props).toEqual({ dir: "ltr" });
  });
});
