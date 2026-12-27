/**
 * A stand-in for Expo's update server (#534), by the protocol that
 * `expo-updates` speaks. It offers one exported update, or none. Apps built with
 * its address ask it at each launch.
 */
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

const TYPES = { png: 'image/png', jpg: 'image/jpeg', ttf: 'font/ttf', otf: 'font/otf', mp4: 'video/mp4', webp: 'image/webp' };
const digest = (name, encoding, content) => createHash(name).update(content).digest(encoding);

/** What `expo export` wrote to `folder`, as the manifest of an update made now. */
export function updateOf(folder, system) {
  const { bundle, assets } = JSON.parse(readFileSync(join(folder, 'metadata.json'), 'utf8')).fileMetadata[system];
  const asset = (path, key, contentType) => ({ hash: digest('sha256', 'base64url', readFileSync(join(folder, path))), key, contentType, url: `/files/${path}` });
  return {
    folder,
    manifest: {
      id: randomUUID(),
      createdAt: new Date().toISOString(),
      launchAsset: asset(bundle, digest('md5', 'hex', readFileSync(join(folder, bundle))), 'application/javascript'),
      assets: assets.map(({ path, ext }) => ({ ...asset(path, basename(path), TYPES[ext] ?? 'application/octet-stream'), fileExtension: `.${ext}` })),
      metadata: {},
      extra: { expoClient: JSON.parse(readFileSync(join(folder, 'expo-config.json'), 'utf8')) },
    },
  };
}

/**
 * Set `offer` to what `updateOf` gave. `delay` is how long the bundle takes, in
 * milliseconds, for a slow network. `taken` counts how often it was sent whole.
 */
export async function startUpdateServer(port) {
  const state = { offer: null, delay: 0, taken: 0, asked: [] };
  const server = createServer((request, response) => {
    const { pathname } = new URL(request.url, 'http://x');
    request.resume();
    if (!state.offer) return response.writeHead(204, { 'expo-protocol-version': '1' }).end();
    const { folder, manifest } = state.offer;
    if (pathname === '/manifest') {
      if (request.method === 'GET') state.asked.push(request.headers['expo-channel-name']);
      response.writeHead(200, { 'expo-protocol-version': '1', 'expo-sfv-version': '0', 'content-type': 'application/expo+json', 'cache-control': 'private, max-age=0' });
      const base = `http://${request.headers.host}`;
      const absolute = (asset) => ({ ...asset, url: `${base}${asset.url}` });
      // An update goes only to the builds it was made for: to the one that asks.
      const own = { ...manifest, runtimeVersion: request.headers['expo-runtime-version'], launchAsset: absolute(manifest.launchAsset), assets: manifest.assets.map(absolute) };
      return response.end(request.method === 'HEAD' ? undefined : JSON.stringify(own));
    }
    const asset = [manifest.launchAsset, ...manifest.assets].find(({ url }) => url === pathname);
    if (!asset) return response.writeHead(404).end();
    const isBundle = asset === manifest.launchAsset;
    setTimeout(() => {
      response.writeHead(200, { 'content-type': asset.contentType });
      response.end(readFileSync(join(folder, pathname.slice('/files/'.length))), () => {
        if (isBundle) state.taken += 1;
      });
    }, isBundle ? state.delay : 0);
  });
  await new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  state.close = () => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  };
  return state;
}
