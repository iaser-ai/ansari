/**
 * Type-level test for the catalogue's keys (#499). It is checked by `tsc`
 * (the `typecheck` task), not run by vitest: each `@ts-expect-error` below
 * must stay an error. If a line stops being one, `tsc` reports an unused
 * `@ts-expect-error` and the typecheck fails.
 *
 * It needs `lib/i18n/resources.gen.d.ts`, which `gen:types` writes from
 * `locales/en/*.json` before `typecheck` runs.
 */
import { t } from "@/lib/i18n";

// Known keys compile, in the default namespace and with a namespace prefix.
t("back");
t("account:signedInAs", { name: "Amina" });

// @ts-expect-error: an unknown key.
t("noSuchKey");

// @ts-expect-error: an unknown key in a known namespace.
t("account:noSuchKey");

// @ts-expect-error: a message with {{name}}, called without its options.
t("account:signedInAs");

// @ts-expect-error: the placeholder's value under the wrong name.
t("account:signedInAs", { nmae: "Amina" });
