/**
 * The interface's translation runtime (#499).
 *
 * Importing this module initialises i18next SYNCHRONOUSLY in English
 * (`initAsync: false`, bundled resources), so `t()` works on the first call
 * and the first render. That is also why a component test needs nothing
 * extra: the component imports `useT`, which imports this.
 *
 * Every language's catalogue is a static import registered here. There are no
 * lazy loaders and no run-time `addResourceBundle`, so `changeLanguage` is
 * synchronous, and a key missing in a language falls back to English, key by
 * key, through `fallbackLng`.
 *
 * This module imports nothing native: it must load under vitest's node and
 * jsdom environments. The device's language is read elsewhere, at boot.
 *
 * Keys are typed from the English catalogue (`resources.gen.d.ts`, generated
 * by `scripts/gen-i18n-types.mjs`). An unknown key, or a call that leaves out
 * a message's `{{placeholder}}`, fails `tsc`.
 */
import "./plural-polyfill";
import { createInstance } from "i18next";
import { initReactI18next, Trans, useTranslation } from "react-i18next";
import arAbout from "@/locales/ar/about.json";
import arAccount from "@/locales/ar/account.json";
import arAnswer from "@/locales/ar/answer.json";
import arAuth from "@/locales/ar/auth.json";
import arChat from "@/locales/ar/chat.json";
import arCommon from "@/locales/ar/common.json";
import arErrors from "@/locales/ar/errors.json";
import arHome from "@/locales/ar/home.json";
import arSidebar from "@/locales/ar/sidebar.json";
import arTopics from "@/locales/ar/topics.json";
import enAbout from "@/locales/en/about.json";
import enAccount from "@/locales/en/account.json";
import enAnswer from "@/locales/en/answer.json";
import enAuth from "@/locales/en/auth.json";
import enChat from "@/locales/en/chat.json";
import enCommon from "@/locales/en/common.json";
import enErrors from "@/locales/en/errors.json";
import enHome from "@/locales/en/home.json";
import enSidebar from "@/locales/en/sidebar.json";
import enTopics from "@/locales/en/topics.json";
import { isolate } from "./isolate";

export const DEFAULT_NS = "common";

export const resources = {
  en: {
    common: enCommon,
    about: enAbout,
    account: enAccount,
    answer: enAnswer,
    auth: enAuth,
    chat: enChat,
    errors: enErrors,
    home: enHome,
    sidebar: enSidebar,
    topics: enTopics,
  },
  ar: {
    common: arCommon,
    about: arAbout,
    account: arAccount,
    answer: arAnswer,
    auth: arAuth,
    chat: arChat,
    errors: arErrors,
    home: arHome,
    sidebar: arSidebar,
    topics: arTopics,
  },
} as const;

/** Every namespace, the default first: `t` takes `key` for `common` and `ns:key` for the rest. */
export const NAMESPACES = [
  "common",
  "about",
  "account",
  "answer",
  "auth",
  "chat",
  "errors",
  "home",
  "sidebar",
  "topics",
] as const satisfies readonly (keyof (typeof resources)["en"])[];

export const i18n = createInstance();

void i18n.use(initReactI18next).init({
  resources,
  lng: "en",
  fallbackLng: "en",
  ns: [...NAMESPACES],
  defaultNS: DEFAULT_NS,
  initAsync: false,
  // React escapes text itself; escaping here would double-escape.
  interpolation: { escapeValue: false },
  // Everything is bundled, so nothing ever suspends.
  react: { useSuspense: false },
});

/** `t` for code outside React (notices, toasts raised from plain modules). */
export const t = i18n.t.bind(i18n);

/** `t` for components; re-renders when the language changes. */
export function useT() {
  return useTranslation(NAMESPACES).t;
}

/** The interface language in force; re-renders when it changes. */
export function useLanguage(): string {
  return useTranslation().i18n.language;
}

export { Trans };

/** The interface's direction, from the language in force. */
export function interfaceDir(): "ltr" | "rtl" {
  return i18n.dir(i18n.language) === "rtl" ? "rtl" : "ltr";
}

/** `isolate` for the language in force: see `isolate.ts` for when it wraps. */
export function isolateText(text: string): string {
  return isolate(text, interfaceDir());
}
