import type { Rule } from "./i18n-literals.scan";

/**
 * What the catalogue scan (`i18n-literals.test.ts`) lets stay a literal,
 * each with its reason (#499). An entry with no `text` covers its whole
 * file; with `text`, only hits whose text equals it (or matches it); with
 * `rule`, only hits of that rule. Every entry must still match something:
 * a stale one fails the scan, so this list cannot quietly outgrow the code.
 *
 * Exempt by construction, with no entry here: `testID`/`nativeID` values,
 * style and colour strings, URLs and keys (none is a text prop or a
 * sentence), and these files, whose developer-only `Error` messages are
 * never shown and are not prose-shaped today: `lib/load-script.ts`,
 * `lib/auth/guest.ts`, `lib/surah-names.ts` (surah names stay as they are
 * transliterated).
 *
 * Exempt outside the scan's reach: the static web metadata in `public/`
 * (`index.html`'s `<title>` default, crawler `description`, Open Graph and
 * Twitter tags, `og:image:alt`, the web-font comment, and
 * `site.webmanifest`). Crawlers and install prompts read it before any
 * language is known, so it stays English; the per-route `<Head>` titles
 * and descriptions the app sets at run time are translated.
 */
export type Exemption = {
  file: string;
  text?: string | RegExp;
  rule?: Rule;
  reason: string;
};

export const EXEMPTIONS: readonly Exemption[] = [
  {
    file: "constants/legal.ts",
    reason: "The verbatim Terms and Privacy text: English only, by the owner's decision.",
  },
  {
    file: "lib/sample-citations.ts",
    reason: "A sample answer and its sources: answer content, not interface text.",
  },
  {
    file: "lib/auth/api.ts",
    reason:
      "Each AuthError's English `message`, kept as it was. Every shown one carries a `copy` key; lib/auth/copy-keys.test.ts checks the key's English equals the message.",
  },
  {
    file: "lib/auth/errors.ts",
    reason: "The English `message` of errors that carry a `copy` key (lib/auth/copy-keys.test.ts).",
  },
  {
    file: "lib/api/chat-stream.ts",
    reason: "Developer-only Error messages; a screen shows its own copy.",
  },
  { file: "lib/api/decode.ts", reason: "Developer-only log lines." },
  {
    file: "lib/i18n/languages.ts",
    text: "Bahasa Indonesia",
    reason:
      "A language's name for itself, which the selector shows the same in every interface language. The one-word endonyms are not sentence-shaped and need no entry.",
  },
  {
    file: "lib/api/share.ts",
    reason: "Developer-only Error messages and log lines; the share page shows its own copy.",
  },
  {
    file: "lib/api/streaming.ts",
    reason: "A developer-only Error message; the chat screen shows its own copy.",
  },
  {
    file: "lib/api/mappers.ts",
    text: "Thread documents entry not attached:",
    reason: "A developer-only log line.",
  },
  {
    file: "lib/auth/context.tsx",
    text: "Sign in to the account you want to delete.",
    reason: "A developer-only rejection: the delete page catches it and shows its own copy.",
  },
  {
    file: "components/ErrorFallback.tsx",
    text: "Failed to restart app:",
    reason: "A console line.",
  },
  {
    file: "components/ErrorFallback.tsx",
    text: /^Stack Trace:/,
    reason: "The raw error dump in the developer-only details modal (`__DEV__`).",
  },
  {
    file: "components/LegalPage.tsx",
    text: "Effective Date:",
    reason: "Part of the English legal text it introduces (spec, Appendix A: legal page chrome).",
  },
  { file: "app/about.tsx", text: "Ansari", reason: "The brand, as the masthead sets it." },
  { file: "app/chat/[id].tsx", text: "Ansari", reason: "The brand, as a new thread's page title." },
  {
    file: "lib/document-citations.ts",
    text: /^Encyclopedia of /,
    reason: "The names of two published works, which a source line cites as titles.",
  },
  {
    file: "constants/featured.ts",
    rule: "prop",
    reason:
      "The featured works' titles, as published; their venues and descriptions are translated.",
  },
];
