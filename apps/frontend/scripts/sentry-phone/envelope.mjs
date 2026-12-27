/**
 * Reads the bytes a phone sent to Sentry, and says what is in them that may not
 * be (#534). The names that may appear are in tests/fixtures/sentry-headers.json.
 */
import { readFileSync } from 'node:fs';

export const ALLOWED = JSON.parse(readFileSync(new URL('../../tests/fixtures/sentry-headers.json', import.meta.url), 'utf8'));

/** `{ header, items: [{ header, body }] }`; throws on what is not an envelope. */
export function parseEnvelope(bytes) {
  let at = 0;
  const line = () => {
    const end = bytes.indexOf(10, at);
    const text = bytes.subarray(at, end < 0 ? bytes.length : end).toString('utf8');
    at = end < 0 ? bytes.length : end + 1;
    return text;
  };
  const header = JSON.parse(line());
  const items = [];
  while (at < bytes.length) {
    const text = line();
    if (text === '') continue;
    const item = JSON.parse(text);
    if (item.length === undefined) items.push({ header: item, body: line() });
    else {
      items.push({ header: item, body: bytes.subarray(at, at + item.length).toString('utf8') });
      at += item.length + 1;
    }
  }
  return { header, items };
}

/** Every place that holds a value, as `a.b[].c`. An empty object or list is a place too. */
export function pathsOf(value, at = '') {
  if (typeof value !== 'object' || value === null) return [at];
  const inner = Array.isArray(value)
    ? value.flatMap((one) => pathsOf(one, `${at}[]`))
    : Object.entries(value).flatMap(([key, one]) => pathsOf(one, at ? `${at}.${key}` : key));
  return inner.length === 0 ? [at] : [...new Set(inner)];
}

/** Every text in a value, names of fields included. */
export function textsOf(value) {
  if (typeof value === 'string') return [value];
  if (typeof value !== 'object' || value === null) return [];
  if (Array.isArray(value)) return value.flatMap(textsOf);
  return Object.entries(value).flatMap(([key, one]) => [key, ...textsOf(one)]);
}

/** A path of more than one component. The one form that may have slashes is `app:///main.jsbundle`. */
const isPath = (text) => /[/\\][^/\\]+[/\\]/.test(text.replace(/^app:\/\/\/(?=[^/]*$)/, ''));

/**
 * What is wrong with one request: names that are not on the list, anything but
 * a single event, and paths. `from` is the row of the list: `native` or
 * `javascript`.
 */
export function wrongIn(request, system, from) {
  const allowed = ALLOWED[system][from];
  const { header, items } = parseEnvelope(request.body);
  // Names that may be there with an empty list, and with nothing else.
  const empty = (allowed.empty ?? []).filter((name) => {
    const value = name.split('.').reduce((one, key) => one?.[key], header);
    return Array.isArray(value) && value.length === 0;
  });
  const not = (what, given, list) => given.filter((name) => !list.includes(name)).map((name) => `${what} ${name}`);
  const wrong = [
    ...not('request header', Object.keys(request.headers), allowed.request),
    ...not('envelope header', pathsOf(header), [...allowed.envelope, ...empty]),
  ];
  if (header.sdk?.settings?.infer_ip !== undefined && header.sdk.settings.infer_ip !== 'never') wrong.push('infer_ip is not never');
  if (items.length !== 1 || items[0].header.type !== 'event') wrong.push(`items: ${items.map((item) => item.header.type)}`);
  for (const item of items) {
    wrong.push(...not('item header', pathsOf(item.header), allowed.item));
    if (item.header.type !== 'event') continue;
    const event = JSON.parse(item.body);
    wrong.push(...not('event field', pathsOf(event), ALLOWED.event));
    // A native crash has its message there, which a rule at Sentry deletes.
    if (from === 'javascript' && event.exception.values.some((one) => 'value' in one)) wrong.push('an exception from JavaScript has a value');
    wrong.push(...textsOf(event).filter(isPath).map((text) => `path ${text}`));
  }
  return wrong;
}
