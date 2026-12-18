import { afterEach, describe, expect, it, vi } from "vitest";

const os = vi.hoisted(() => ({ value: "web" }));
vi.mock("react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native")>();
  return {
    ...actual,
    Platform: {
      ...actual.Platform,
      get OS() {
        return os.value;
      },
    },
  };
});

import { pinDirection, pinTextDirection } from "@/lib/pin-direction";

afterEach(() => {
  os.value = "web";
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
    expect(pinTextDirection(ARABIC_QUESTION).style).toEqual({ writingDirection: "rtl" });
    expect(pinTextDirection(ENGLISH_QUESTION).style).toEqual({ writingDirection: "ltr" });
  });

  it("opens the text with its own direction's mark on Android", () => {
    os.value = "android";
    expect(pinTextDirection(ARABIC_QUESTION).mark).toBe("\u200F");
    expect(pinTextDirection(ENGLISH_QUESTION).mark).toBe("\u200E");
  });
});
