# Answers to the plan review, round 1

## Codex

- **Two PRs in the same project.** The architects decided otherwise after the spec: the phones are issue #534, a porch project of its own. Spec and plan now say so.
- **Idle loading shown as open.** Settled and recorded.
- **Part B under-specified.** True for a full plan. It is now an outline, and names what #534's own plan must cover.
- **A real event must carry the map's debug id.** Agreed, and the best point here: W8 now checks the id on the event captured in Chrome.
- **Temporary workflow versus the constraint.** Agreed by the architects, with terms, now in Phase 3. It never merges.
- **Privacy step can escape.** Agreed: the answer must be recorded before the PR is marked ready. It is not a phase, because an answer that has not come would block porch.
- **`lessons-learned.md`; the volume tests.** Both added.

## Gemini

- **DSN missing in the `maps` stage.** Agreed. It is declared there, with the self-hosting variables. `upload` also fails when its view of the DSN differs from the one `prepare` recorded, so this fault can never be silent.
- **Release above the install.** Agreed; moved.
- **Flag forwarding.** Kept: it was run here and wrote the maps, and `prepare` fails when there is none.
- **Trimming in the token check.** Agreed; it is a small Node script now.
- **Vitest and `.web.ts`.** Agreed; `report.ts` stands between.
- **Phase 4 runs `prepare`; code from the original error; events without an error; limits before keeping; negative controls per surface; guard and config held equal; `app.config.ts` in Part B.** All added.
- **`playwright-core`.** Cut. Chrome is driven through its debugging port.

## Claude

- **W3 has no mechanism.** Agreed; `transport.ts` rebuilds the envelope.
- **Client wiring.** Agreed; parser, transport, mechanism, time and route are named, and a test requires frames.
- **`sentry-cli` on Alpine.** Checked: its Linux binary is statically linked. The image build runs it.
- **Release above the install; `playwright-core`.** As above.
- **Privacy step.** As above.
- **Spec says "same project".** Agreed; the spec is changed.
- **`external`.** It is a documented value of `--source-maps` in the installed CLI's help. Kept.
- **SDK in the entry file; idle in jsdom; the import test's precedent; loose types; `SENTRY_URL`; causes and non-errors; B1; the tripwire is not the check.** All added.
