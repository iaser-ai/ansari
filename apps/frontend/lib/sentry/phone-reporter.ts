import type { PhoneConfig } from './config';
import { createLimits } from './limits';
import { setReporter } from './report';
import type { Mechanism } from './web-reporter';

/**
 * JavaScript error reporting on iOS and Android (#534). Listens for the same
 * three failures as the web. Native crashes never come through here: Sentry's
 * native code catches and sends them, as phone-client.ts has set it up.
 */

/** A failure as it was when it happened. */
export interface PhoneFailure {
  error: unknown;
  mechanism: Mechanism;
  /** Seconds since the epoch. */
  at: number;
}

export interface PhoneClient {
  capture: (failure: PhoneFailure) => void;
  /**
   * Settles when what was captured is with native code, or `timeout` ms after
   * that is up; at once when it did not start. If native code never answers,
   * it never settles.
   */
  flush: (timeout: number) => PromiseLike<unknown>;
}

type GlobalHandler = (error: unknown, isFatal?: boolean) => void;

/** What React Native and Hermes put on the global object. */
export interface PhoneGlobal {
  ErrorUtils?: { getGlobalHandler: () => GlobalHandler; setGlobalHandler: (handler: GlobalHandler) => void };
  HermesInternal?: {
    enablePromiseRejectionTracker?: (options: {
      allRejections: boolean;
      onUnhandled: (id: number, error: unknown) => void;
    }) => void;
  } | null;
}

/** How long a fatal error may hold the app open so that its report is stored. */
export const FATAL_FLUSH_MS = 2_000;

/**
 * Starts reporting. Never throws: it runs before the router, so a failure here
 * would stop the app. Both are functions: `readConfig` so that a failure to read
 * it stays in here, `load` so that the SDK is not evaluated without one.
 */
export function startPhoneReporting(...args: Parameters<typeof listen>): void {
  try {
    listen(...args);
  } catch {
    // The app runs without reporting.
  }
}

function listen(
  readConfig: () => PhoneConfig | null,
  load: () => { createPhoneClient: (config: PhoneConfig) => PhoneClient | null },
  target: PhoneGlobal = globalThis as PhoneGlobal,
): void {
  const config = readConfig();
  if (!config) return;
  const client = load().createPhoneClient(config);
  // Nothing is listened to then, so a fatal error closes the app at once, as without a DSN.
  if (!client) return;
  const allowed = createLimits();

  const report = (error: unknown, mechanism: Mechanism) => {
    try {
      if (error === undefined || error === null || !allowed(error)) return;
      client.capture({ error, mechanism, at: Date.now() / 1000 });
    } catch {
      // Reporting must not add a failure of its own.
    }
  };

  const { ErrorUtils: errorUtils, HermesInternal: hermes } = target;
  if (errorUtils) {
    const previous = errorUtils.getGlobalHandler();
    let closing = false;
    errorUtils.setGlobalHandler((error, isFatal) => {
      if (!isFatal) {
        report(error, { type: 'onerror', handled: true });
        previous(error, isFatal);
        return;
      }
      // The app is closing on the first one already.
      if (closing) return;
      closing = true;
      report(error, { type: 'onerror', handled: false });
      // The previous handler closes the app, so the report goes first. It runs
      // in every case, and once.
      const close = () => {
        if (!closing) return;
        closing = false;
        previous(error, isFatal);
      };
      setTimeout(close, FATAL_FLUSH_MS);
      flushed(client).then(close, close);
    });
  }
  hermes?.enablePromiseRejectionTracker?.({
    allRejections: true,
    onUnhandled: (_id, error) => report(error, { type: 'onunhandledrejection', handled: false }),
  });
  setReporter((error) => report(error, { type: 'react_error_boundary', handled: true }));
}

async function flushed(client: PhoneClient): Promise<void> {
  await client.flush(FATAL_FLUSH_MS);
}
