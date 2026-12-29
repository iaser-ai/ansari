/**
 * Plural rules for every interface language, wherever the engine lacks them.
 *
 * i18next picks a plural form (`_one`, `_few`, `_other`, …) through
 * `Intl.PluralRules`. Hermes may not provide it, and without it every
 * count would read the same in every language, English included. The
 * polyfill installs itself only when the engine's own `Intl.PluralRules` is
 * missing or wrong (`polyfill.js` checks first); otherwise the native one is
 * kept and the locale data below only sits in a buffer.
 *
 * The locale data is imported BEFORE the polyfill, so it is buffered and
 * registered when the polyfill installs. Keep the list in step with the
 * language table: one file per interface language.
 */
import "@formatjs/intl-pluralrules/locale-data/en.js";
import "@formatjs/intl-pluralrules/locale-data/ar.js";
import "@formatjs/intl-pluralrules/locale-data/ur.js";
import "@formatjs/intl-pluralrules/locale-data/ta.js";
import "@formatjs/intl-pluralrules/locale-data/tr.js";
import "@formatjs/intl-pluralrules/locale-data/bs.js";
import "@formatjs/intl-pluralrules/locale-data/id.js";
import "@formatjs/intl-pluralrules/locale-data/fr.js";
import "@formatjs/intl-pluralrules/polyfill.js";
