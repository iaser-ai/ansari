# Answers to the plan reviews (round 1)

The "repository moved" warnings are from my own commit to the plan while the reviews ran. No code changed.

## Codex (REQUEST_CHANGES)

1. **The phones' 30-second timer would run on the web: agreed.** Both phone effects return early there, with a hook test at
   30 seconds, visible and hidden.
2. **B5's comparison: agreed.** The same exported files under both Caddyfiles, without `Date`.
3. **B7 and B7b coverage: agreed**, every case named is in the table, and that removing the token needs JavaScript.
4. **Nested share paths:** only `/share/` with one segment is put back.
5. **C1:** `railway.toml` names the three switches; the plan says how C1 and C2 read with A alone.
6. **Cutting the request count: kept.** It is a short check of the rates the API's owner agreed to.

## Gemini (REQUEST_CHANGES)

1. **The 30-second timer: agreed**, as above.
2. **Setting the timer again after a held-back ask: agreed**, stated in the file's row and tested for both cases, with the
   change of timer when the screen clears and the reset for tests.
3. **`{env.…}` and not `{$…}`: agreed**, with a quoted `"true"` in the image script. The throwaway trial already used it.
4. **Minor points: agreed.** B7 assertions, the hash, `railway.toml`, the takeover test. For B5 only `Date` is left out: the
   files are the same, so `Etag` and `Last-Modified` must be equal.

## Claude (COMMENT)

1. **C1's split: agreed**, stated per phase and for A alone.
2. **How the variable is read: agreed**, as above.
3. **`noindex` on `/share/*` under maintenance:** kept on purpose and in the image script.
4. **`verdictOf` needs no change: agreed**, the edit is dropped.
5. **The takeover test runs as the web: agreed**, noted under A7.
6. **Lifetime of the remembered address: agreed**, with a test of two takeovers.
7. **The `apps/api` suite: agreed**, for both phases, since both add to RELEASE.md.
8. **B5 with two image builds:** solved by the comparison above, which needs one.
