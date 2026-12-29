import { existsSync, readFileSync, statSync } from 'node:fs';
import type { RequestListener } from 'node:http';
import path from 'node:path';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.ttf': 'font/ttf',
  '.woff2': 'font/woff2',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
};

/** An address with a broken escape is no file's name, and is left as it is. */
function decoded(pathname: string): string {
  try {
    return decodeURIComponent(pathname);
  } catch {
    return pathname;
  }
}

/**
 * The exported site: its files, and `index.html` for every other address. It
 * stands in for the image's Caddy, whose own rules (`/auth/apple`, the header on
 * `/share/*`) it does not have.
 */
export class Site {
  /** Addresses answered with a 404: a fault. */
  readonly missing = new Set<string>();

  constructor(private readonly dir: string) {}

  reset(): void {
    this.missing.clear();
  }

  readonly handle: RequestListener = (request, response) => {
    const { pathname } = new URL(request.url ?? '/', 'http://site');
    if (this.missing.has(pathname)) {
      response.writeHead(404).end();
      return;
    }
    const asked = path.join(this.dir, decoded(pathname));
    const ours = asked.startsWith(this.dir + path.sep) && existsSync(asked) && statSync(asked).isFile();
    const file = ours ? asked : path.join(this.dir, 'index.html');
    const content = readFileSync(file);
    response.setHeader('content-type', TYPES[path.extname(file)] ?? 'application/octet-stream');
    response.setHeader('accept-ranges', 'bytes');
    // WebKit asks for a video in ranges, and plays none without them.
    const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? '');
    if (!range) {
      response.end(content);
      return;
    }
    const from = Number(range[1]);
    const to = range[2] ? Math.min(Number(range[2]), content.length - 1) : content.length - 1;
    response.writeHead(206, { 'content-range': `bytes ${from}-${to}/${content.length}` });
    response.end(content.subarray(from, to + 1));
  };
}
