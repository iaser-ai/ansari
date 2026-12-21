# air-507 thread

- 2026-12-20: Scan 8 added to apps/repo-scans (`tests/codev-media.test.ts`, logic in `tests/scan.ts`). Reads sizes of git-tracked files only; counts png/jpg/jpeg/gif/webp/mp4/mov/webm under `codev/` (extension case-insensitive); fails over 300 KiB per file (strictly greater) or over 2 MiB in all. Failure names the files and points to a never-merged evidence branch.
- Current tree: 5 files, 493.3 KiB, largest 110.8 KiB, 0 over the cap (2738 tracked files).
- Real-tree negative checks (intent-to-add plants, removed after): one 301 KiB png → fails naming it; six 290 KiB webp (2233 KiB total) → fails on budget naming all 11. Planted-list tests cover the same, plus near misses at/under each cap.
- 2026-12-22: added scan 8 to the CI repo-scans job comment (.github/workflows/ci.yml), at the architect's ask, so the comment lists every scan the job runs.
