/**
 * A stand-in for the part of Sentry that takes source maps (#468), so that the
 * real `sentry-cli` can be run against an upload that is accepted or refused.
 * Plain Node: the image check on the review branch runs it too.
 *
 *   node tests/fixtures/sentry-server.mjs <port> accept|refuse
 */
import { Buffer } from 'node:buffer';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

/** Resolves to `{ url, requests, close }`; `requests` lists method, path and body. */
export function startSentryServer({ accept, port = 0, host = '127.0.0.1', onRequest }) {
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
      if (!accept) return answer(401, { detail: 'Invalid token' });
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
          accept: ['release_files', 'artifact_bundles', 'artifact_bundles_v2'],
        });
      }
      if (path.endsWith('/assemble/')) {
        // The first question is which chunks are missing: all of them.
        const { chunks: wanted } = JSON.parse(requests.at(-1).body.toString());
        const uploaded = requests.some((one) => one.method === 'POST' && one.path.endsWith('/chunk-upload/'));
        return answer(200, uploaded ? { state: 'ok', missingChunks: [] } : { state: 'not_found', missingChunks: wanted });
      }
      return answer(200, {});
    });
  });
  return new Promise((resolve) => {
    server.listen(port, host, () => {
      resolve({
        url: `http://${host}:${server.address().port}/`,
        requests,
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
