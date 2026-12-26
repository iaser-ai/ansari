// The test helper's listener is the server the tests' own calls reach (#580).
// It once listened on every interface while the tests dialled 127.0.0.1; on
// macOS another process on 127.0.0.1 with the same port then answered instead,
// and whole files failed on its 404s (#415).
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';

import { serveApp } from './helpers/service';

const cleanups: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const portOf = (server: Server) => (server.address() as AddressInfo).port;

/** Another process's server: bound to 127.0.0.1, answering 404 to everything. */
async function startStranger(port: number): Promise<Server> {
  const server = createServer((_req, res) => res.writeHead(404).end('stranger'));
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  cleanups.push(() => new Promise((resolve) => server.close(resolve)));
  return server;
}

function serviceApp() {
  const app = express();
  app.get('/', (_req, res) => {
    res.send('service');
  });
  return app;
}

async function serve(app: Parameters<typeof serveApp>[0]) {
  const served = await serveApp(app);
  cleanups.push(served.close);
  return served;
}

describe("the helper's listener", () => {
  it('is refused a port another server holds on 127.0.0.1, rather than sharing it', async () => {
    const port = portOf(await startStranger(0));
    const app = serviceApp();
    // The helper asks for port 0, which never picks a held port; this app puts it on the stranger's.
    const onStrangersPort: Parameters<typeof serveApp>[0] = {
      listen: (_port, ...rest) => app.listen(port, ...rest),
    };
    const answer = serve(onStrangersPort).then(async ({ url }) => (await fetch(url)).text());
    await expect(answer).rejects.toMatchObject({ code: 'EADDRINUSE' });
  });

  it('keeps its port: a server that comes later cannot take 127.0.0.1 on it', async () => {
    const { url } = await serve(serviceApp());
    await expect(startStranger(Number(new URL(url).port))).rejects.toMatchObject({ code: 'EADDRINUSE' });
    expect(await (await fetch(url)).text()).toBe('service');
  });
});
