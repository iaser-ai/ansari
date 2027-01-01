// Stops one statement of a running request, so that a test can act at a chosen
// point between two others (#483). Nothing in the product knows about it: it
// replaces `query` on the pglite client the service uses. better-auth's drizzle
// adapter opens no transaction unless asked, so a held statement blocks nobody.
import type { PGlite } from '@electric-sql/pglite';

type Query = (...args: unknown[]) => Promise<unknown>;

/** Runs `intercept` in place of the first statement that matches `pattern` after `skip` others, once. */
function interceptOnce(
  client: PGlite,
  pattern: RegExp,
  intercept: (run: () => Promise<unknown>) => Promise<unknown>,
  skip = 0
) {
  let toSkip = skip;
  const original = client.query;
  const query = original.bind(client) as Query;
  const restore = () => {
    client.query = original;
  };
  client.query = ((...args: unknown[]) => {
    if (!pattern.test(String(args[0])) || toSkip-- > 0) return query(...args);
    restore();
    return intercept(() => query(...args));
  }) as PGlite['query'];
  return restore;
}

export type Held = {
  /** Settles once the statement has been reached; rejects if it never is, so a race test cannot pass by not racing. */
  reached: Promise<void>;
  /** Lets the statement run. */
  release: () => void;
};

const unreleased = new Set<() => void>();

/**
 * Releases whatever is still held. For `afterEach`: a test that fails while it
 * holds a statement would otherwise leave a request open, and the service could
 * never close.
 */
export function releaseHeld(): void {
  for (const release of unreleased) release();
}

/** Holds the first statement that matches `pattern`, after `skip` others that do, until `release()`. */
export function holdStatement(client: PGlite, pattern: RegExp, { skip = 0, withinMs = 5_000 } = {}): Held {
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = () => {
      unreleased.delete(release);
      resolve();
    };
  });
  unreleased.add(release);
  const reached = new Promise<void>((resolve, reject) => {
    const restore = interceptOnce(client, pattern, async (run) => {
      clearTimeout(timer);
      resolve();
      await released;
      return run();
    }, skip);
    const timer = setTimeout(() => {
      restore();
      reject(new Error(`no statement matched ${pattern} within ${withinMs} ms`));
    }, withinMs);
  });
  return { reached, release };
}

/**
 * Runs `then` between the first statement that matches `pattern` and its caller's
 * next step: the statement has its result, the caller does not have it yet.
 */
export function afterStatement(client: PGlite, pattern: RegExp, then: () => Promise<unknown>): { ran: () => boolean } {
  let ran = false;
  interceptOnce(client, pattern, async (run) => {
    const result = await run();
    ran = true;
    await then();
    return result;
  });
  return { ran: () => ran };
}

/** Makes the first statement that matches `pattern`, after `skip` others that do, fail. `failed()` says whether it was reached. */
export function failStatement(client: PGlite, pattern: RegExp, error: Error, { skip = 0 } = {}): { failed: () => boolean } {
  let failed = false;
  interceptOnce(client, pattern, async () => {
    failed = true;
    throw error;
  }, skip);
  return { failed: () => failed };
}
