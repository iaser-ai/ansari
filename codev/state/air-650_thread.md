# air-650: the promotion of 2 January, the 0013 apply, RELEASE.md and the API's deploy record

- **The email verification change (#645) was open when this started.** So `apps/api/railway.toml` changes
  here, and RELEASE.md's "Deploy settings" sentence ("max 3 retries") is left for #645, which rewrites it.
  Once this is merged, #645's sentence "`apps/api/railway.toml` still records 3" is false and its test in
  `release-doc.test.ts` fails until both say 10.
- **The smoke test was run as now written, without Docker:** Postgres 18 by `initdb` on 5433, both
  journals, both builds, health 200 and 200, register, log in, the grant (shown: exit 2, admin route
  403; `--confirm`: exit 0, admin route 200), teardown. Step 6, the real question, was not run, nor was step
  5's direct path at apps/auth.
- **The first wording was wrong, and only the run showed it:** exporting an empty `SENTRY_DSN` for the
  shell made `grant-admin.ts` fail, because apps/auth's environment check refuses an empty value. The
  two values are now on apps/api's own commands.
- With the local file's `ENVIRONMENT=development` and `NODE_ENV=production`, apps/api's health answers
  500 and the log names `ENVIRONMENT`.
- The same false statement as in the toml (a health check that guards `backend`'s deploys) stood in two
  more places in RELEASE.md, checklist step 5 and the `MAINTENANCE_MODE` bullet. Both are corrected.
