# Spec 479, specify, iteration 1: answers to the reviews

Gemini: lane skipped (CLI not installed). Codex: REQUEST_CHANGES. Claude: REQUEST_CHANGES.

## Codex

1. **Shared package vs copy is left open while R4 and the criteria require the package.**
   Agreed. The spec now decides for the package (R4), and the open question records the
   copy as the owner's fallback with exactly what changes under it: the window constant
   is declared in apps/api and tested equal, and the one criterion that names the package
   is replaced by an equality test (marked in place).
2. **"Sentry disabled" reads as nothing logged.** Agreed, a wording fault. Now: it still
   writes the log line and sends no event.
3. **An escaped error is logged twice (wrapper, then `onRequestError`).** Agreed. Reporting
   a marked error now does nothing at all: no log line, no event, no count against the
   floor.
4. **Privacy tests do not cover caller-provided fields.** Agreed in part. Added: an `Error`
   passed as a field, at any depth, is reduced by the module, with a marker test (criteria
   and scenario 10). The field type admits only primitives and plain containers of them.
   Not added: a runtime allowlist for string content. No mechanism can tell a safe string
   from an unsafe one, so the spec says plainly that string fields are checked by review
   of each call in this work, not by a mechanism.
5. **Reverts for every scenario are excessive.** Agreed. Reverts are now required for the
   guards only (scrub, backstop, report-once, floor, wrapper fallback, source scan);
   response pins need none.

## Claude

1. **R6 freezes bodies whose text is derived from the failure; name the sites and record a
   follow-up.** Agreed on substance, not on naming them. The spec now says R6 holds for
   every body as it is today whatever its text is derived from, and that the no-marker
   criteria apply to log lines and events, not to bodies, so the pins and the privacy
   criteria cannot be read against each other. The sites are not listed: the repository
   is public and the architect's brief forbids an inventory in public text. The specifics
   and the follow-up go to the architect directly.
2. **"The engine hands the failure up" is not what the facilitator does today.** Agreed.
   R1 now says this is an internal contract change, and R4 defines it (*The engine's
   error event*): one internal field with the original error or a named condition, the
   facilitator stops reporting, consumers report at their place, and the response pins
   prove the field never reaches a client. Added a risk row for it.
3. **Existing tests that mock `@sentry/nextjs` are an unacknowledged ripple.** Agreed.
   Added as a risk with its handling: each is moved to assert on the module with the same
   intent, none is deleted or weakened, and the review gives the count.
4. **`beforeSend` is already `scrubRequestEvent`.** Agreed. The backstop joins
   `SENTRY_REQUEST_PRIVACY.beforeSend`, after `scrubRequestEvent`, which is unchanged; the
   #333 suites then exercise it too.
5. **`Sentry.addBreadcrumb` and fields that quote error text.** Agreed. The breadcrumb
   calls are inert and are removed; the scan covers that call. A "what is lost" paragraph
   states that any field, line or message carrying text from an error carries name and
   code instead, without listing calls.
6. **Where apps/api gets the 60 seconds.** Agreed. The shared package owns the constant;
   `@ansari/auth`'s `limits.SERVER_ERROR_EVENT_WINDOW` keeps its name and takes its value
   from it.
7. **`transpilePackages`; client components.** Agreed. Both stated: the package is
   source-only and listed in `transpilePackages` and `globalDependencies`; client
   components are outside the rule.
8. **Cut per-place full-pipeline tests.** Agreed. Per place: the response pin plus one
   assertion that the reporter was called once with that place, over one table of place
   constants. Through the real pipeline: one test per distinct path (six).

## Also changed, from the architect (PR #446)

A route added after this work is covered without a list: the wrapper reports any 5xx the
reporter was not told about, the suite fails when that fallback fires, and an unwrapped
handler fails the scan.
