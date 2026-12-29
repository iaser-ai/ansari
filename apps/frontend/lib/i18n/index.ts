/**
 * The interface's translation runtime (#499).
 *
 * Importing this module initialises i18next SYNCHRONOUSLY in English
 * (`initAsync: false`, bundled resources), so `t()` works on the first call
 * and the first render. That is also why a component test needs nothing
 * extra: the component imports `useT`, which imports this.
 *
 * Every language's catalogue is a static import. There are no lazy loaders,
 * so `changeLanguage` is synchronous, and a key a language lacks falls back
 * to English, key by key, through `fallbackLng`.
 *
 * Only REVIEWED text is registered at init (`reviewedResources`): English,
 * and each offered language without the keys `offered.json` still lists as
 * pending (drafts that arrived after it was offered), so those keys fall back
 * to English too. A build that shows drafts (`drafts-rule.ts`) adds every
 * catalogue whole at boot (`registerDrafts`), before the language is
 * chosen. A build that does not cannot select an unoffered language, and has
 * none of its text registered either.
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
import bsAbout from "@/locales/bs/about.json";
import bsAccount from "@/locales/bs/account.json";
import bsAnswer from "@/locales/bs/answer.json";
import bsAuth from "@/locales/bs/auth.json";
import bsChat from "@/locales/bs/chat.json";
import bsCommon from "@/locales/bs/common.json";
import bsErrors from "@/locales/bs/errors.json";
import bsHome from "@/locales/bs/home.json";
import bsSidebar from "@/locales/bs/sidebar.json";
import bsTopics from "@/locales/bs/topics.json";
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
import frAbout from "@/locales/fr/about.json";
import frAccount from "@/locales/fr/account.json";
import frAnswer from "@/locales/fr/answer.json";
import frAuth from "@/locales/fr/auth.json";
import frChat from "@/locales/fr/chat.json";
import frCommon from "@/locales/fr/common.json";
import frErrors from "@/locales/fr/errors.json";
import frHome from "@/locales/fr/home.json";
import frSidebar from "@/locales/fr/sidebar.json";
import frTopics from "@/locales/fr/topics.json";
import idAbout from "@/locales/id/about.json";
import idAccount from "@/locales/id/account.json";
import idAnswer from "@/locales/id/answer.json";
import idAuth from "@/locales/id/auth.json";
import idChat from "@/locales/id/chat.json";
import idCommon from "@/locales/id/common.json";
import idErrors from "@/locales/id/errors.json";
import idHome from "@/locales/id/home.json";
import idSidebar from "@/locales/id/sidebar.json";
import idTopics from "@/locales/id/topics.json";
import taAbout from "@/locales/ta/about.json";
import taAccount from "@/locales/ta/account.json";
import taAnswer from "@/locales/ta/answer.json";
import taAuth from "@/locales/ta/auth.json";
import taChat from "@/locales/ta/chat.json";
import taCommon from "@/locales/ta/common.json";
import taErrors from "@/locales/ta/errors.json";
import taHome from "@/locales/ta/home.json";
import taSidebar from "@/locales/ta/sidebar.json";
import taTopics from "@/locales/ta/topics.json";
import trAbout from "@/locales/tr/about.json";
import trAccount from "@/locales/tr/account.json";
import trAnswer from "@/locales/tr/answer.json";
import trAuth from "@/locales/tr/auth.json";
import trChat from "@/locales/tr/chat.json";
import trCommon from "@/locales/tr/common.json";
import trErrors from "@/locales/tr/errors.json";
import trHome from "@/locales/tr/home.json";
import trSidebar from "@/locales/tr/sidebar.json";
import trTopics from "@/locales/tr/topics.json";
import urAbout from "@/locales/ur/about.json";
import urAccount from "@/locales/ur/account.json";
import urAnswer from "@/locales/ur/answer.json";
import urAuth from "@/locales/ur/auth.json";
import urChat from "@/locales/ur/chat.json";
import urCommon from "@/locales/ur/common.json";
import urErrors from "@/locales/ur/errors.json";
import urHome from "@/locales/ur/home.json";
import urSidebar from "@/locales/ur/sidebar.json";
import urTopics from "@/locales/ur/topics.json";
import offered from "@/locales/offered.json";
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
  ur: {
    common: urCommon,
    about: urAbout,
    account: urAccount,
    answer: urAnswer,
    auth: urAuth,
    chat: urChat,
    errors: urErrors,
    home: urHome,
    sidebar: urSidebar,
    topics: urTopics,
  },
  ta: {
    common: taCommon,
    about: taAbout,
    account: taAccount,
    answer: taAnswer,
    auth: taAuth,
    chat: taChat,
    errors: taErrors,
    home: taHome,
    sidebar: taSidebar,
    topics: taTopics,
  },
  tr: {
    common: trCommon,
    about: trAbout,
    account: trAccount,
    answer: trAnswer,
    auth: trAuth,
    chat: trChat,
    errors: trErrors,
    home: trHome,
    sidebar: trSidebar,
    topics: trTopics,
  },
  bs: {
    common: bsCommon,
    about: bsAbout,
    account: bsAccount,
    answer: bsAnswer,
    auth: bsAuth,
    chat: bsChat,
    errors: bsErrors,
    home: bsHome,
    sidebar: bsSidebar,
    topics: bsTopics,
  },
  id: {
    common: idCommon,
    about: idAbout,
    account: idAccount,
    answer: idAnswer,
    auth: idAuth,
    chat: idChat,
    errors: idErrors,
    home: idHome,
    sidebar: idSidebar,
    topics: idTopics,
  },
  fr: {
    common: frCommon,
    about: frAbout,
    account: frAccount,
    answer: frAnswer,
    auth: frAuth,
    chat: frChat,
    errors: frErrors,
    home: frHome,
    sidebar: frSidebar,
    topics: frTopics,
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

type Bundle = Record<string, string>;
type Catalogue = Record<string, Bundle>;

/**
 * What a build that shows no drafts registers: English whole, each offered
 * language without its pending keys, and nothing of an unoffered language.
 * The catalogue test holds `pending` to exactly an offered language's draft
 * and missing keys, so this registers no draft.
 */
export function reviewedResources(
  all: Record<string, Catalogue> = resources,
  offeredFile: Record<string, { pending?: string[] }> = offered,
): Record<string, Catalogue> {
  const out: Record<string, Catalogue> = {};
  for (const [lang, catalogue] of Object.entries(all)) {
    if (lang !== "en" && !Object.prototype.hasOwnProperty.call(offeredFile, lang)) continue;
    const pending = new Set(offeredFile[lang]?.pending ?? []);
    out[lang] = {};
    for (const [ns, bundle] of Object.entries(catalogue)) {
      out[lang][ns] = Object.fromEntries(Object.entries(bundle).filter(([key]) => !pending.has(`${ns}:${key}`)));
    }
  }
  return out;
}

export const i18n = createInstance();

void i18n.use(initReactI18next).init({
  resources: reviewedResources(),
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

/**
 * Register every catalogue whole, drafts included: only in a build that
 * shows drafts, called by `bootLanguage` once the switch is read. Idempotent.
 */
export function registerDrafts(): void {
  for (const [lang, catalogue] of Object.entries(resources as Record<string, Catalogue>)) {
    for (const [ns, bundle] of Object.entries(catalogue)) i18n.addResourceBundle(lang, ns, bundle, true, true);
  }
}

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
