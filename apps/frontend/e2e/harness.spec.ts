import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { API, AUTH, PORTS, SITE } from './addresses.mjs';
import { checkExport } from './check-export';
import { PAST, PERSON } from './fixtures/content';
import { listen } from './servers/listen';
import { type App, expect, noneUnseen, test } from './test';

/** What the other tests lean on: that nothing goes wrong without a test turning red. */

interface Sent {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

/** A request from the page itself, as the app would make it. Its status, or null when it was blocked. */
const from = (app: App, url: string, init: Sent = {}) =>
  app.page.evaluate(
    ([address, options]) =>
      fetch(address, options).then(
        (response) => response.status,
        () => null,
      ),
    [url, init] as const,
  );

const json = (body: object): Sent => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

test('a request to anywhere else is blocked, and noted', async ({ app }) => {
  await app.page.goto('/');
  expect(await from(app, 'https://api-staging.askansari.ai/api/health')).toBeNull();
  expect(noneUnseen(app).outside).toEqual(['https://api-staging.askansari.ai/api/health']);
  app.unseen.outside.length = 0;
});

test('a web socket is blocked, and noted', async ({ app }) => {
  await app.page.goto('/');
  await app.page.evaluate(
    () => new Promise((resolve) => new WebSocket('wss://api-staging.askansari.ai/socket').addEventListener('close', resolve)),
  );
  expect(noneUnseen(app).outside).toEqual(['wss://api-staging.askansari.ai/socket']);
  app.unseen.outside.length = 0;
});

test('a request the mock does not know is a 501, and noted', async ({ app }) => {
  await app.page.goto('/');
  expect(await from(app, `${AUTH}/api/auth/not-mocked`)).toBe(501);
  expect(noneUnseen(app).unmocked).toEqual(['auth: GET /api/auth/not-mocked']);
  app.backend.unexpected.length = 0;
});

test('a request the mock breaks on is a 500, and noted', async ({ app }) => {
  await app.page.goto('/');
  expect(await from(app, `${AUTH}/api/auth/sign-in/email`, { method: 'POST', body: 'not JSON' })).toBe(500);
  expect(noneUnseen(app).unmocked).toEqual([expect.stringContaining('auth: POST /api/auth/sign-in/email: SyntaxError')]);
  app.backend.unexpected.length = 0;
});

test('an error in the page is noted', async ({ app }) => {
  await app.page.goto('/');
  await app.page.evaluate(() => void setTimeout(() => { throw new Error('made up'); }));
  await expect.poll(() => app.unseen.pageErrors).toEqual(['made up']);
  app.unseen.pageErrors.length = 0;
});

test('the API answers nobody without a token, and nobody with what is another account’s', async ({ app }) => {
  const { backend, page } = app;
  const reader = backend.addAccount(PERSON);
  const thread = backend.addThread(reader, PAST.title, PAST.question, PAST.reply);
  await page.goto('/');

  expect(await from(app, `${API}/api/v2/threads`)).toBe(401);
  expect(await from(app, `${API}/api/v2/threads`, { headers: { authorization: 'Bearer made-up' } })).toBe(401);
  expect(noneUnseen(app).refused).toEqual(['GET /api/v2/threads', 'GET /api/v2/threads']);
  backend.refused.length = 0;

  const jwtOf = (person: { email: string; password: string }) =>
    page.evaluate(
      async ([auth, init]) => {
        const { token } = (await (await fetch(`${auth}/api/auth/sign-in/email`, init)).json()) as { token: string };
        const minted = await fetch(`${auth}/api/auth/token`, { headers: { authorization: `Bearer ${token}` } });
        return ((await minted.json()) as { token: string }).token;
      },
      [AUTH, json(person)] as const,
    );
  const stranger = { ...PERSON, email: 'someone-else@example.com' };
  backend.addAccount(stranger);
  const read = (jwt: string, address: string) => from(app, address, { headers: { authorization: `Bearer ${jwt}` } });
  const address = `${API}/api/v2/threads/${thread.id}`;
  const own = await jwtOf(PERSON);
  const other = await jwtOf(stranger);
  expect([await read(own, address), await read(own, `${address}/documents`)]).toEqual([200, 200]);
  expect([await read(other, address), await read(other, `${address}/documents`)]).toEqual([404, 404]);
});

test('an export that is missing, or calls anywhere else, is refused', ({}, info) => {
  const built = (name: string, script?: string) => {
    const dir = info.outputPath(name);
    mkdirSync(dir, { recursive: true });
    if (script !== undefined) {
      writeFileSync(path.join(dir, 'index.html'), '');
      writeFileSync(path.join(dir, 'app.js'), script);
    }
    return () => checkExport(dir);
  };
  expect(built('missing')).toThrow('No web export in missing/');
  expect(built('staging', 'call("https://api-staging.askansari.ai")')).toThrow(`not built to call ${API}`);
  expect(built('half', `call("${API}")`)).toThrow(`not built to call ${AUTH}`);
  expect(built('ours', `call("${API}", "${AUTH}")`)).not.toThrow();
});

test('a port in use is named', async ({ app }) => {
  expect(app.page.url()).toBe('about:blank');
  await expect(listen('a second site', PORTS.site, () => {})).rejects.toThrow(`Port ${PORTS.site}, for a second site, is taken.`);
});

test('a fault must stop a flow, at the named assertion', async ({ app }) => {
  await app.page.goto('/');
  const box = app.page.getByTestId('chat-input');
  await expect(app.stopsAt('the box shows', () => app.check('the box shows', box).toBeVisible())).rejects.toThrow('The fault went unnoticed');
  await expect(app.stopsAt('the box is gone', () => app.check('the box shows', box).toHaveText('x', { timeout: 100 }))).rejects.toThrow('The flow stopped somewhere else');
  await expect(app.stopsAt('the box shows', () => app.page.goto(`${SITE}:nowhere`))).rejects.toThrow('The flow stopped somewhere else');
  await app.stopsAt('the box is gone', () => app.check('the box is gone', box).toBeHidden());
});
