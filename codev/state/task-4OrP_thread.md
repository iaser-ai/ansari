# task-4OrP: RELEASE.md matches the repo-level EXPO_TOKEN

## 2026-12-18
- Brief: docs only. The owner ruled the Expo token stays one repository-level secret, with no per-Environment token and no approval on production. RELEASE.md described the setup that was not chosen as a prerequisite still to do.
- Re-checked with gh: `EXPO_TOKEN` is a repository secret (2026-10-11); of the three Environments only `preview` exists, with no protection rules, no branch policy and 0 secrets; EAS Build ran 3 times on 2026-10-11 from develop, all success; EAS Update has no runs.
- Fixed in four places: RELEASE.md's section, the header comments of `eas-build.yml` and `eas-update.yml` (comments only), and `apps/frontend/README.md`, which pointed to RELEASE.md for "who approves production".
- Left as history: `air-268_thread.md` and the spec 466 review, which record what was true or planned when written.
- Doc-reading tests pass: apps/api 215, apps/repo-scans 17.
