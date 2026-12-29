# bugfix-608: the end-to-end job runs in Playwright's own image

**Investigate.** The cut-off run's log has the cause: `playwright install --with-deps`
fetched 140 MB of system packages from Ubuntu's server at 197 kB/s, 11 min 50 s of a
15-minute job. The tests had started and were passing when the limit came.

Playwright publishes an image for the exact installed version, 1.64.0, for Intel and ARM.
Before any change, the committed tree ran in it unchanged, on a Mac (ARM), as user 1001:
41 of 41 end-to-end tests passed.

**Decisions.**
- The `resolute` image (Ubuntu 26.04), not the default (`noble`, 24.04): it is the system
  `ubuntu-latest` gives the job today, so the WebKit build and its libraries stay the same.
- `--user 1001`, the runner's user, as Playwright's own CI example has it. The checkout
  belongs to that user, so git and turbo see a repository they own.
- No digest beside the tag. Docker goes by the digest and ignores the tag, so a bump that
  moved only the tag would pass the version test and still run the old image.
- The version test is scan 10 in `apps/repo-scans`: its CI job is required and runs on
  every pull request, a Dependabot bump included. Dependabot does not move the image, so
  its Playwright pull request will fail there until someone moves the tag. That is meant.

**Not changed.** `mcp.yml` also fetches system packages (Chromium's) from Ubuntu's server.
Its job builds and runs a container as well, so it cannot move the same way.

**A trap.** zsh does not split `$T` into words. A first round of negative tests with the
command in a variable ran nothing and looked quiet. Print the exit code of each.

**In CI.** Four attempts on the pull request, 41 of 41 each time. Pulling and starting the
image took 21 to 32 s, where the install took 26 to 46 s on a good day and over 12 minutes on
the bad one. The job as a whole is no faster than on a good day. The image comes from
Microsoft's registry, so that is now the outside server the job depends on.

A run made to fail on a scratch branch (deleted since) kept its report from inside the
container.

**Another trap.** `$C:refs/heads/…` in zsh applies the `:r` modifier: write `${C}:refs/…`. The
push failed, and `gh run download` with an empty run id then fetched some other run's report,
which looked like the answer.

**Reviews.** gemini, codex and claude approved. Two stale comments mended.

**Approved.** The owner approved the PR gate (2026-12-29, 08:36 UTC). CI was green on the head
the approval was given on. Merging by merge commit once `codev check pr` is clear.
