/**
 * The terms a person is asked to agree to (#484). `version` is the effective
 * date shown on the terms, and what an acceptance row stores. `sha256` is the
 * hash of the text it stands for: apps/frontend/constants/__fixtures__/terms.md,
 * with LF line endings.
 *
 * Changing `version` asks everyone again. Scan 9 in apps/repo-scans fails when
 * this, the date the app shows and the text disagree. It imports this file, so
 * this file imports nothing.
 */
export const CURRENT_TERMS = {
  version: '2026-10-06',
  sha256: '1580698bbc580445082e4460354d96285857069c70690320cabafdd6d23488de',
} as const;
