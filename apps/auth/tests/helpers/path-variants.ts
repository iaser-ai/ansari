// The spelling variants a router could still map to one endpoint, and a sender
// that puts each on the wire exactly as written. fetch() resolves dot segments
// and turns backslashes into slashes before sending (WHATWG URL parsing), so a
// variant sent through it never reaches the server as spelled.
import { request } from 'node:http';

import { BASE, freshIp } from './service';

/**
 * `prefix + path` and the spellings of it a lenient router could map to the
 * same handler: case, trailing slashes, percent-encoding (single and double)
 * of the first segment, doubled slashes, dot segments, a backslash, a query.
 * The first entry is the exact spelling itself.
 */
export function pathVariants(prefix: string, path: string): string[] {
  const full = `${prefix}${path}`;
  const [, first = '', ...rest] = path.split('/');
  const encodedFirst = `%${first.charCodeAt(0).toString(16)}${first.slice(1)}`;
  const tail = rest.length ? `/${rest.join('/')}` : '';
  return [
    full,
    full.toUpperCase(),
    `${prefix}/${first.toUpperCase()}/${rest.join('/')}`.replace(/\/$/, ''),
    `${full}/`,
    `${full}//`,
    `${prefix}/${encodedFirst}${tail}`,
    `${prefix}/${encodedFirst.replace('%', '%25')}${tail}`,
    `${prefix}//${path.slice(1)}`,
    `${prefix}/./${path.slice(1)}`,
    `${prefix}/x/..${path}`,
    `${prefix}\\${path.slice(1)}`,
    `${full}?x=1`,
  ];
}

export type RawOptions = {
  method?: string;
  bearer?: string;
  headers?: Record<string, string>;
  body?: string;
};

/** One request whose target is sent byte for byte, from a fresh client IP. */
export function sendRaw(
  baseUrl: string,
  target: string,
  { method = 'GET', bearer, headers = {}, body }: RawOptions = {}
): Promise<{ status: number; body: string }> {
  const { hostname, port } = new URL(baseUrl);
  const all: Record<string, string> = { origin: BASE, 'x-real-ip': freshIp(), ...headers };
  if (bearer) all.authorization = `Bearer ${bearer}`;
  if (body !== undefined) all['content-type'] ??= 'application/json';
  return new Promise((resolve, reject) => {
    const req = request({ host: hostname, port: Number(port), method, path: target, headers: all }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => (text += chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text }));
    });
    req.on('error', reject);
    req.end(body);
  });
}
