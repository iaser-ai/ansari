/**
 * A stand-in for the part of Sentry that takes source maps (#468), and the
 * phones' native symbols and mapping files (#534), so that the real
 * `sentry-cli` can be run against an upload that is accepted or refused. Plain
 * Node: the image check on the review branch runs it too.
 *
 *   node tests/fixtures/sentry-server.mjs <port> accept|refuse
 */
import { Buffer } from 'node:buffer';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

/** The parts of a multipart body, by file name: `sentry-cli` names each chunk by its checksum. */
function parts(request, body) {
  const boundary = /boundary="?([^";]+)/.exec(request.headers['content-type'] ?? '')?.[1];
  const out = new Map();
  if (!boundary) return out;
  const line = Buffer.from(`--${boundary}`);
  for (let from = body.indexOf(line); from >= 0; ) {
    const next = body.indexOf(line, from + line.length);
    if (next < 0) break;
    const start = body.indexOf('\r\n\r\n', from) + 4;
    const name = /filename="([^"]+)"/.exec(body.subarray(from, start).toString('latin1'))?.[1];
    if (name) out.set(name, body.subarray(start, next - 2));
    from = next;
  }
  return out;
}

/** What an assembled upload is: `maps`, `mapping` (Android's names) or `symbols`. */
function kindOf(path, asked) {
  if (path.includes('/artifactbundle/')) return 'maps';
  return Object.values(asked).every(({ name }) => /proguard/.test(name)) ? 'mapping' : 'symbols';
}

/**
 * Resolves to `{ url, requests, files, close }`. `requests` lists method, path
 * and body; `files` what was put together from uploaded chunks: the kind, the
 * content, and for a native file the name and debug id `sentry-cli` gave it. `accept` is a yes or a
 * no to everything, or a function of the kind, to refuse one of them alone.
 */
export function startSentryServer({ accept, port = 0, host = '127.0.0.1', onRequest }) {
  const files = [];
  const chunksHere = new Map();
  const content = (chunks) => Buffer.concat(chunks.map((chunk) => chunksHere.get(chunk)));
  const requests = [];
  const server = createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      const path = request.url.split('?')[0];
      requests.push({ method: request.method, path, body: Buffer.concat(chunks) });
      onRequest?.(requests.at(-1));
      const answer = (status, body) => {
        response.writeHead(status, { 'content-type': 'application/json' });
        response.end(JSON.stringify(body));
      };
      // As Sentry does, whatever it is told to accept.
      const token = /^Bearer (\S+)/.exec(request.headers.authorization ?? '')?.[1];
      if (!accept || !token) return answer(401, { detail: 'Invalid token' });
      const refused = (kind) => typeof accept === 'function' && !accept(kind);
      if (path.endsWith('/chunk-upload/') && request.method === 'GET') {
        return answer(200, {
          url: `http://${request.headers.host}/api/0/organizations/o/chunk-upload/`,
          chunkSize: 8388608,
          chunksPerRequest: 64,
          maxRequestSize: 33554432,
          maxFileSize: 2147483648,
          concurrency: 1,
          hashAlgorithm: 'sha1',
          compression: [],
          accept: ['release_files', 'artifact_bundles', 'artifact_bundles_v2', 'debug_files', 'proguard'],
        });
      }
      if (path.endsWith('/chunk-upload/')) for (const [name, part] of parts(request, requests.at(-1).body)) chunksHere.set(name, part);
      if (path.endsWith('/assemble/')) {
        const asked = JSON.parse(requests.at(-1).body.toString());
        const kind = kindOf(path, asked);
        if (refused(kind)) return answer(403, { detail: `No ${kind} here` });
        if (path.endsWith('/difs/assemble/')) {
          // Several files in one question, by their checksum. `sentry-cli`
          // sends the chunks that are missing and asks again.
          const states = Object.entries(asked).map(([checksum, { name, debug_id: id, chunks }]) => {
            const missingChunks = chunks.filter((chunk) => !chunksHere.has(chunk));
            if (missingChunks.length > 0) return [checksum, { state: 'not_found', missingChunks }];
            if (!files.some((file) => file.checksum === checksum)) files.push({ kind, name, id, checksum, content: content(chunks) });
            return [checksum, { state: 'created', missingChunks: [] }];
          });
          return answer(200, Object.fromEntries(states));
        }
        const missingChunks = asked.chunks.filter((chunk) => !chunksHere.has(chunk));
        if (missingChunks.length > 0) return answer(200, { state: 'not_found', missingChunks });
        if (!files.some((file) => file.checksum === asked.checksum)) files.push({ kind, checksum: asked.checksum, content: content(asked.chunks) });
        return answer(200, { state: 'ok', missingChunks: [] });
      }
      return answer(200, {});
    });
  });
  return new Promise((resolve) => {
    server.listen(port, host, () => {
      resolve({
        url: `http://${host}:${server.address().port}/`,
        requests,
        files,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [port, mode] = process.argv.slice(2);
  // One line per request, with the maps it carries: an uploaded bundle is a zip
  // archive, in which file names are plain text.
  const onRequest = ({ method, path, body }) => {
    const maps = new Set(body.toString('latin1').match(/_expo\/[\w/.-]*?\.js\.map/g));
    console.log([method, path, `${body.length} bytes`, ...maps].join(' '));
  };
  const { url } = await startSentryServer({ accept: mode === 'accept', port: Number(port), host: '127.0.0.1', onRequest });
  console.log(`listening on ${url}, will ${mode}`);
}
