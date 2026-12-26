/**
 * What a phone talks to in check-sentry-phone.mjs (#534): a stand-in for Sentry
 * that keeps every request, and a server that tells the planted JavaScript what
 * to do. Two ports, so that nothing but a report reaches the first one.
 */
import { createServer } from 'node:http';
import { gunzipSync } from 'node:zlib';

function listen(port, answer) {
  const server = createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('error', () => {});
    request.on('end', () => answer(request, response, Buffer.concat(chunks)));
  });
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

export async function startCollector({ port, planPort }) {
  const state = {
    /** Each request as it arrived, unpacked. */
    requests: [],
    /** Each envelope that JavaScript gave to native code. */
    bridge: [],
    plan: { failures: [] },
    offline: false,
  };
  const sentry = await listen(port, (request, response, body) => {
    if (state.offline) return request.socket.destroy();
    const packed = request.headers['content-encoding'] === 'gzip';
    state.requests.push({ url: request.url, headers: request.headers, body: packed ? gunzipSync(body) : body });
    response.setHeader('content-type', 'application/json');
    response.end('{"id":"x"}');
  });
  const plans = await listen(planPort, (request, response, body) => {
    response.setHeader('content-type', 'application/json');
    if (request.url === '/bridge') state.bridge.push(JSON.parse(body.toString('utf8')));
    response.end(JSON.stringify(state.plan));
  });
  state.close = async () => {
    for (const server of [sentry, plans]) {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  };
  return state;
}
