// @vitest-environment jsdom
import React from "react";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * The addresses the About page gives a reader (#557): the owner's, in every
 * language, each opening what it says. The page is rendered through
 * react-native-web; navigation, motion and native modules are stood in for.
 */
vi.mock("expo-router", () => ({
  router: { push: vi.fn(), back: vi.fn(), replace: vi.fn(), canGoBack: () => false },
}));
vi.mock("expo-router/head", () => ({ default: () => null }));
vi.mock("react-native-reanimated", () => {
  const chain = { duration: () => chain, easing: () => chain, reduceMotion: () => chain };
  return {
    default: {
      View: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
    },
    FadeIn: chain,
    ReduceMotion: { System: "system" },
    Easing: { bezier: () => () => 0 },
    cubicBezier: () => "ease-out",
    useReducedMotion: () => false,
  };
});
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock("@/hooks/useDesktop", () => ({ useDesktop: () => true }));
vi.mock("@/hooks/useSidebarCollapsed", () => ({ useSidebarInset: () => ({}) }));
vi.mock("@/hooks/useScreenLandmark", () => ({ useScreenLandmark: () => ({}) }));
vi.mock("@/hooks/useEntrance", () => ({ useEntrance: () => undefined }));
vi.mock("@/components/PressableScale", () => ({
  PressableScale: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("@expo/vector-icons", () => ({ Feather: () => null }));
vi.mock("@/components/HeaderBar", () => ({ HeaderBar: () => null }));
vi.mock("@/components/GlassCircleButton", () => ({ GlassCircleButton: () => null }));
vi.mock("@/components/AnsariMarkBrass", () => ({ AnsariMarkBrass: () => null }));
const link = vi.hoisted(() => ({ openEmail: vi.fn(), openExternalLink: vi.fn() }));
vi.mock("@/lib/link", () => link);

import About from "@/app/about";
import { i18n, registerDrafts } from "@/lib/i18n";
import { LANGUAGES } from "@/lib/i18n/languages";

// Every language but English is drafts: registered as a build that shows drafts does.
registerDrafts();

const EMAIL = "feedback@askansari.ai";
const DOCS = "docs.askansari.ai";
const CODES = LANGUAGES.map((language) => language.code);
const LOCALES = resolve(__dirname, "..", "locales");

afterEach(async () => {
  cleanup();
  vi.clearAllMocks();
  await i18n.changeLanguage("en");
});

describe("the About page (#557)", () => {
  it.each(CODES)("%s: shows the owner's addresses, and each opens", async (code) => {
    await act(async () => void (await i18n.changeLanguage(code)));
    const page = render(<About />);
    // The page is really in this language, not fallen back to English.
    expect(page.container.textContent).toContain(i18n.getResource(code, "about", "sectionTouch"));
    expect(page.container.textContent).not.toContain("ansari.chat");

    const emails = page.getAllByText(EMAIL);
    expect(emails).toHaveLength(2);
    for (const email of emails) fireEvent.click(email);
    expect(link.openEmail.mock.calls).toEqual([[EMAIL], [EMAIL]]);

    fireEvent.click(page.getByText(DOCS));
    expect(link.openExternalLink.mock.calls).toEqual([[`https://${DOCS}/`]]);
  });
});

describe("the source code link (#557)", () => {
  it.each(CODES)(
    "%s: one link, on the project's name, and the sentence keeps its words",
    async (code) => {
      await act(async () => void (await i18n.changeLanguage(code)));
      const page = render(<About />);
      const sentence = i18n.getResource(code, "about", "builds") as string;
      const project = /<2>(.+)<\/2>/.exec(sentence)![1];

      const paragraph = page.getByText(project, { selector: "[role=link]" }).parentElement!;
      expect(paragraph.textContent).toBe(sentence.replace(/<\/?\d>/g, ""));
      const links = page.getAllByRole("link").filter((element) => paragraph.contains(element));
      expect(links.map((element) => element.textContent)).toEqual([project]);
      fireEvent.click(links[0]);
      expect(link.openExternalLink.mock.calls).toEqual([["https://github.com/iaser-ai/ansari"]]);
    }
  );
});

describe("the catalogues", () => {
  // An address in a sentence comes from the code, as a value: typed into a
  // translation, it would stay behind when the address changes.
  const ADDRESS = /[\w-]+@[\w-]+\.\w+|https?:\/\/|\bansari\.chat\b|\baskansari\.ai\b/i;

  it("the scan finds an address, and passes a near miss", () => {
    for (const bad of [
      "<1>docs.ansari.chat</1>",
      "docs.askansari.ai",
      "a@b.org",
      "https://x.org",
    ]) {
      expect(bad).toMatch(ADDRESS);
    }
    for (const good of ["<1>{{docs}}</1>.", "<0>{{email}}</0>", "Ask Ansari. Chat now"]) {
      expect(good).not.toMatch(ADDRESS);
    }
  });

  it.each(CODES)("%s: about.json types no address of its own", (code) => {
    expect(readdirSync(join(LOCALES, code))).toContain("about.json");
    const about = JSON.parse(readFileSync(join(LOCALES, code, "about.json"), "utf8")) as Record<
      string,
      string
    >;
    expect(Object.keys(about).length).toBeGreaterThan(30);
    expect(Object.entries(about).filter(([, text]) => ADDRESS.test(text))).toEqual([]);
  });
});
