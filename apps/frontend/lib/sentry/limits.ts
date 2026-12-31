import { framesOf, read, safeName, safeValue } from './fields';

/** The same failure is reported once in this long. */
export const REPEAT_WINDOW_MS = 60_000;
/** No more than this many reports in one page load or app launch. */
export const MAX_REPORTS = 20;

/** A line of a stack that names a place, in any engine: it ends in line and column. */
const PLACE = /:\d+:\d+\)?$/;

/**
 * What makes two failures the same: type, code and the top frame. Held in
 * memory only, never sent.
 */
export function failureKey(error: unknown): string {
  const top = framesOf(error)
    .split('\n')
    .find((line) => PLACE.test(line));
  return [safeName(read(error, 'name')), safeValue(error) ?? '', top?.trim() ?? ''].join('|');
}

/**
 * Says whether a failure may be reported, and counts it when it may. In
 * memory, so a reload starts again. After the last report nothing more is
 * remembered, so a burst of different failures cannot grow it.
 */
export function createLimits(now: () => number = Date.now): (error: unknown) => boolean {
  const last = new Map<string, number>();
  let reports = 0;
  return (error) => {
    if (reports >= MAX_REPORTS) return false;
    const key = failureKey(error);
    const at = now();
    const before = last.get(key);
    if (before !== undefined && at - before < REPEAT_WINDOW_MS) return false;
    last.set(key, at);
    reports += 1;
    return true;
  };
}
