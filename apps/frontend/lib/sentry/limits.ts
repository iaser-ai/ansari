import { read, safeName, safeValue } from './fields';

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
  const stack = read(error, 'stack');
  const message = read(error, 'message');
  // The message comes first in V8 and Hermes and may itself look like a place.
  const text = typeof stack === 'string' ? stack : '';
  const at = typeof message === 'string' && message ? text.indexOf(message) : -1;
  const frames = at >= 0 ? text.slice(at + (message as string).length) : text;
  const top = frames.split('\n').find((line) => PLACE.test(line)) ?? '';
  return [safeName(read(error, 'name')), safeValue(error) ?? '', top.trim()].join('|');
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
