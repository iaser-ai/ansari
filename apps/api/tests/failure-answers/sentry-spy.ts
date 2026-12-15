// The spy the failure-answer pins read to see where a failure was reported
// (spec 479, phase 4). A pin file replaces `captureException` of
// `@sentry/nextjs` with it and leaves the rest of the SDK as it is:
//
//   vi.mock('@sentry/nextjs', async (importOriginal) => (await import('./sentry-spy')).sentryWithSpy(importOriginal));
import { vi } from 'vitest';

export const captureException = vi.fn();

/**
 * The SDK with `captureException` replaced. The SDK is CommonJS, and only some
 * of its exports are the imported module's own properties: the rest are found
 * on its `default` (the `module.exports` object), so both are copied.
 */
export async function sentryWithSpy(importOriginal: () => Promise<unknown>): Promise<Record<string, unknown>> {
  const actual = (await importOriginal()) as Record<string, unknown>;
  const sdk: Record<string, unknown> = {};
  for (const source of [actual.default, actual]) {
    if (typeof source !== 'object' || source === null) continue;
    for (const name of Object.getOwnPropertyNames(source)) sdk[name] = (source as Record<string, unknown>)[name];
  }
  return { ...sdk, captureException };
}

/** The `server-error` tag of every event sent since the spy was last cleared, in order. */
export function reportedPlaces(): unknown[] {
  return captureException.mock.calls.map(([, hint]) => (hint as { tags?: Record<string, unknown> })?.tags?.['server-error']);
}
