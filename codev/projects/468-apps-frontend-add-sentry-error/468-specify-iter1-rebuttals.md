# Answers to the spec review, round 1

The spec was revised once, for these three reviews and for the architect's and the security architect's notes, which arrived in the same period.

## Codex

- **Native scrub narrower than the allowlist.** Agreed. The full allowlist now applies to native crashes; P2 checks for any field outside it.
- **`debug_meta` not enumerated; `<page>` on native names.** Agreed. Image fields are listed. The `<page>` mapping is web only; native paths are cut to their last component.
- **The architect's stop was not shown as blocking.** Agreed. It is now a named gate in Constraints, with the files it covers.
- **Merge-blocking versus owner checks; one PR or two.** Agreed. Two PRs, decided by the architect. Every criterion is marked (merge) or (after); the two phone checks are one (P6).
- **`suppressed` after the cap.** Resolved by removing the counter. After the twentieth event nothing is sent or remembered until a reload.
- **W5 "each web row".** Agreed. The failing cases are named (now W6).
- **Bundle size without a rule.** Agreed. Above 40 kB compressed it goes to the architect.

## Gemini

- **Native start options, sessions, message, transaction, fingerprint, mechanism, threads, drop on error, update tags.** Agreed, all added. Sessions are called out because they never pass `beforeSend`.
- **Commit variable not named.** Agreed: `EXPO_PUBLIC_RELEASE`, mapped in the dashboard, following the existing `ANSARI_RELEASE` and the rule that our code reads no `RAILWAY_*` name.
- **No-DSN row versus the production-host row.** Agreed. Every check applies only when a DSN is set. Only the image build uploads, and a bad DSN or environment at run time means Sentry is not started.
- **`/auth/apple` tripwire.** Agreed. Its assertion is replaced by a stronger one, and the address is in W2 and the scenarios.
- **Secondary points.** `turbo.json` needs no change, the slugs are committed, client reports are off, the development row is reworded, and the memory of the limiter is bounded.
- **Cut the phone part to a second spec.** Partly: it is a second PR in the same project, by the architect's decision.
- **Cut `suppressed`.** Agreed.

## Claude

- **`apple-return-page.test.ts`.** Agreed; as above, with the Apple authorization code among the markers.
- **`no-test-switch.test.ts` and `web-image.test.ts`.** Agreed; both are named in Constraints.
- **How the native SDK learns its DSN and environment.** Agreed. They are written in when the native project is generated, and the consequence is stated: a native crash's environment and release are fixed at build time.
- **The stale comment in `packages/types`.** Agreed. B2 covers source comments, and the file goes on the list to the architect.
- **`turbo.json` may need nothing.** Agreed and stated. The stop stays, because the architect asked for it and it also covers the Dockerfile and the workflow.
- **Which version; how W5 is verified; the update job row; the `ErrorBoundary` path.** All stated now.
- **Secret mount.** Checked: Railway does not support it in Dockerfile builds. The token gets stages of its own.
- **Keep `suppressed`.** Not followed. Two reviewers found it underspecified or cuttable, and its loss costs little.
- **"At most five causes".** Kept; it is the SDK's own limit, and the spec now says so.
