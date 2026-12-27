import path from 'node:path';
import { expect, test as base, type Locator, type Page } from '@playwright/test';
import { API, AUTH, EXPORT_DIR, PORTS, SITE } from './addresses.mjs';
import { Backend } from './servers/backend';
import { listen } from './servers/listen';
import { Site } from './servers/site';

/** How long an assertion waits, and how long the one a fault should stop at does. */
const PATIENCE = 10_000;
const AT_THE_FAULT = 3_000;

/** What went wrong in a test without anything on the page showing it. */
interface Unseen {
  /** Requests to anywhere but this suite's own servers, and every web socket: the app has none. They are blocked. */
  outside: string[];
  pageErrors: string[];
}

/**
 * What a flow is given. Every assertion in a flow goes through `check` or `poll`
 * with a name of its own, which is what `stopsAt` looks for.
 */
export class App {
  private expected: string | null = null;

  constructor(
    readonly page: Page,
    readonly backend: Backend,
    readonly site: Site,
    readonly unseen: Unseen,
  ) {}

  private patience(name: string): number {
    return name === this.expected ? AT_THE_FAULT : PATIENCE;
  }

  check(name: string, locator: Locator) {
    return expect.configure({ timeout: this.patience(name) })(locator, name);
  }

  poll<T>(name: string, read: () => T | Promise<T>) {
    return expect.poll(read, { message: name, timeout: this.patience(name) });
  }

  /**
   * Runs a flow with a fault in place, and passes only if the flow stops at the
   * assertion called `name`. One that passes, or stops anywhere else, is a failure:
   * then the flow does not show what it says it shows.
   */
  async stopsAt(name: string, flow: (app: App) => Promise<unknown>): Promise<void> {
    this.expected = name;
    let stopped: unknown;
    try {
      await flow(this);
    } catch (error) {
      stopped = error;
    } finally {
      this.expected = null;
    }
    if (stopped === undefined) throw new Error(`The fault went unnoticed: the flow passed. Expected it to stop at "${name}".`);
    const message = stopped instanceof Error ? stopped.message : String(stopped);
    if (message.replace(/^Error: /, '').split('\n')[0] !== name) {
      throw new Error(`The flow stopped somewhere else. Expected "${name}".`, { cause: stopped });
    }
  }
}

interface Servers {
  backend: Backend;
  site: Site;
}

/** What a test says it expects to have gone unseen. Everything else fails it. */
export const noneUnseen = (app: App) => ({
  outside: app.unseen.outside,
  pageErrors: app.unseen.pageErrors,
  unmocked: app.backend.unexpected,
  refused: app.backend.refused,
});

export const test = base.extend<{ app: App }, { servers: Servers }>({
  // One worker, so one set of servers: the ports are baked into the export.
  servers: [
    async ({}, provide) => {
      const backend = new Backend();
      const site = new Site(path.resolve(__dirname, '..', EXPORT_DIR));
      const closers: (() => Promise<void>)[] = [];
      try {
        closers.push(await listen('the exported site', PORTS.site, site.handle));
        closers.push(await listen('the mock API', PORTS.api, backend.api));
        closers.push(await listen('the mock auth service', PORTS.auth, backend.auth));
        await provide({ backend, site });
      } finally {
        await Promise.all(closers.map((close) => close()));
      }
    },
    { scope: 'worker' },
  ],

  app: async ({ context, page, servers: { backend, site } }, provide) => {
    backend.reset();
    site.reset();
    const unseen: Unseen = { outside: [], pageErrors: [] };
    const ours = [SITE, API, AUTH];
    await context.route(
      (url) => !ours.includes(url.origin),
      (route) => {
        unseen.outside.push(route.request().url());
        return route.abort();
      },
    );
    // Web sockets do not go through `route`.
    await context.routeWebSocket(
      () => true,
      (socket) => {
        unseen.outside.push(socket.url());
        return socket.close();
      },
    );
    page.on('pageerror', (error) => unseen.pageErrors.push(error.message));

    const app = new App(page, backend, site, unseen);
    await provide(app);

    expect(noneUnseen(app), 'something went wrong that the page did not show').toEqual({
      outside: [],
      pageErrors: [],
      unmocked: [],
      refused: [],
    });
  },
});

export { expect };
