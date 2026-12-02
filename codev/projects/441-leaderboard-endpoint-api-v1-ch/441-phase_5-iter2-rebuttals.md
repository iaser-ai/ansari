# Phase 5, iteration 2: responses to the reviews

Reviews: Claude APPROVE, Codex REQUEST_CHANGES, Gemini skipped (`agy` CLI not installed).

## Codex

### Step 7 of the release procedure deleted the variable on staging and production at once — accepted, fixed

The procedure runs once per environment, and during staging's run production still serves the
old code, which compares against that variable. Deleting production's variable then would have
closed the production endpoint (the old route answers 503 "not configured" without it).

`RELEASE.md` step 7 now says: delete it **in this environment only**, once that release is
settled; after staging's release production's variable stays set until production's own
release. `cutover-docs.test.ts` pins the wording and refuses the old "on staging and on
production". The removal scan's allowance is the new first line of that step.

## Claude (approve; comments)

- The long line in `apps/api/.env.example`: left; it is one comment line from phase 4 and the
  env-template test reads the file by line.
- The enumerated turbo inputs as ongoing maintenance: agreed; it goes into the review's lessons.
- `arch-critical.md`'s cap is checked by hand (10 facts, 25 lines): unchanged; MAINTAIN owns it.
