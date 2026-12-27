/**
 * Reads the bytes a phone sent to Sentry, and says what is in them that may not
 * be (#534). The names that may appear are in tests/fixtures/sentry-fields.json.
 */
import { readFileSync } from 'node:fs';

export const ALLOWED = JSON.parse(readFileSync(new URL('../../tests/fixtures/sentry-fields.json', import.meta.url), 'utf8'));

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

/** The places of a value whose text, or whose own name, `isWanted`. */
export function placesOf(value, isWanted, at = '') {
  if (typeof value === 'string') return isWanted(value) ? [at] : [];
  if (typeof value !== 'object' || value === null) return [];
  if (Array.isArray(value)) return [...new Set(value.flatMap((one) => placesOf(one, isWanted, `${at}[]`)))];
  const inner = Object.entries(value).flatMap(([key, one]) => {
    const path = [...(at ? [at] : []), isWanted(key) ? '(its name)' : key].join('.');
    return [...(isWanted(key) ? [path] : []), ...placesOf(one, isWanted, path)];
  });
  return [...new Set(inner)];
}

/** A path of more than one component. The one form that may have slashes is `app:///main.jsbundle`. */
const isPath = (text) => /[/\\][^/\\]+[/\\]/.test(text.replace(/^app:\/\/\/(?=[^/]*$)/, ''));
/** A name that ends in `.*` stands for every name in that place: registers, permissions, and names that code chose. */
const listed = (name, list) => list.some((one) => one === name || (one.endsWith('.*') && name.startsWith(one.slice(0, -1))));

/** The names of an event's threads, each number as `N`: no rule at Sentry can delete one, so a new kind is looked at. */
const threadsOf = (event) => [...new Set((event.threads?.values ?? []).map(({ name }) => name).filter(Boolean).map((name) => name.replace(/\d+/g, 'N')))];

/**
 * What is wrong with one request: names that are not on the list (of fields, and
 * of a native crash's threads), anything but a single event, and in a report from JavaScript a message or a path. `from` is
 * the row of the list: `native` or `javascript`. A native crash holds its message
 * and paths; the rules at Sentry are for the first.
 */
export function wrongIn(request, system, from) {
  const allowed = ALLOWED[system][from];
  const { header, items } = parseEnvelope(request.body);
  // Names that may be there with an empty list, and with nothing else: what is in a list has a name of its own.
  const empty = (allowed.empty ?? []).filter((name) => Array.isArray(name.split('.').reduce((one, key) => one?.[key], header)));
  const not = (what, given, list) => given.filter((name) => !listed(name, list)).map((name) => `${what} ${name}`);
  const wrong = [
    ...not('request header', Object.keys(request.headers), allowed.request),
    ...not('envelope header', pathsOf(header), [...allowed.envelope, ...empty]),
  ];
  // Android's native half does not ask for it: there the project's setting is the only lock.
  const silent = system === 'android' && from === 'native';
  const asks = (where, { sdk }) => {
    const said = sdk?.settings?.infer_ip;
    if (said !== 'never' && !(silent && said === undefined)) wrong.push(`${where}: infer_ip is ${said}, not never`);
  };
  asks('envelope header', header);
  if (items.length !== 1 || items[0].header.type !== 'event') wrong.push(`items: ${items.map((item) => item.header.type)}`);
  for (const item of items) {
    wrong.push(...not('item header', pathsOf(item.header), allowed.item));
    if (item.header.type !== 'event') continue;
    const event = JSON.parse(item.body);
    asks('event', event);
    wrong.push(...not('event field', pathsOf(event), from === 'javascript' ? ALLOWED.javascript : allowed.event));
    if (from !== 'javascript') {
      wrong.push(...threadsOf(event).filter((name) => !allowed.threads.includes(name)).map((name) => `thread name ${name}`));
      continue;
    }
    if (event.exception.values.some((one) => 'value' in one)) wrong.push('an exception from JavaScript has a value');
    // `America/Argentina/Ushuaia` is no path. Its shape is scrub.ts's to hold.
    const { timezone, ...device } = event.contexts?.device ?? {};
    if (timezone !== undefined && !/^[A-Za-z][\w+-]*(?:\/[\w+-]+){0,2}$/.test(timezone)) wrong.push(`time zone ${timezone}`);
    wrong.push(...textsOf({ ...event, contexts: { ...event.contexts, device } }).filter(isPath).map((text) => `path ${text}`));
  }
  return wrong;
}
