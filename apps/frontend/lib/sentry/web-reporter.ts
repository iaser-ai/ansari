import { reportingConfig, type ReportingConfig } from './config';
import { createLimits } from './limits';
import { setReporter } from './report';
import { routePattern, type Route } from './route';

/**
 * Error reporting on the web (#468): this small part listens from the start,
 * and the Sentry SDK comes later in a file of its own, because it is about a
 * fifth of the size of the whole app and the first screen must not wait for
 * it. Failures are kept until it arrives.
 */

/** How a failure was caught, in Sentry's words. */
export interface Mechanism {
  type: 'onerror' | 'onunhandledrejection' | 'react_error_boundary';
  handled: boolean;
}

/** A failure as it was when it happened, whenever it is sent. */
export interface Failure {
  error: unknown;
  mechanism: Mechanism;
  /** Seconds since the epoch. */
  at: number;
  route: Route;
}

export type Capture = (failure: Failure) => void;
type LoadClient = () => Promise<{ createCapture: (config: ReportingConfig) => Capture }>;

/** After the page has loaded, where the browser cannot say that it is idle (Safari). */
const IDLE_FALLBACK_MS = 2_000;
/** Between two tries for the SDK while failures wait for it, so that a page that fails in a loop does not ask in a loop. */
export const RETRY_PAUSE_MS = 10_000;

/**
 * Starts reporting, unless the bundle is not configured for it. Never throws:
 * it runs before the router, so a failure here would stop the app.
 */
export function startWebReporting(...args: Parameters<typeof listen>): void {
  try {
    listen(...args);
  } catch {
    // The app runs without reporting.
  }
}

/** `load` is a parameter for the tests only. */
function listen(
  win: Window,
  config: ReportingConfig | null = reportingConfig(),
  load: LoadClient = () => import('./web-client'),
): void {
  if (!config) return;

  const allowed = createLimits();
  let kept: Failure[] = [];
  let capture: Capture | null = null;
  let loading = false;
  /** On the page's own clock, which does not jump. */
  let retryAt = 0;

  const connect = () => {
    if (capture || loading || win.performance.now() < retryAt) return;
    loading = true;
    load()
      .then(({ createCapture }) => {
        capture = createCapture(config);
        const waiting = kept;
        kept = [];
        waiting.forEach(capture);
      })
      // Offline, or a tab older than the deployment: the failures stay kept,
      // and a later one tries again. Swallowed here, or this rejection would
      // be reported by the listener below.
      .catch(() => {
        if (kept.length > 0) retryAt = win.performance.now() + RETRY_PAUSE_MS;
      })
      .then(() => {
        loading = false;
      });
  };

  const report = (error: unknown, mechanism: Mechanism) => {
    try {
      // The browser gives no object for an error it hides from the page.
      if (error === undefined || error === null) return;
      if (!allowed(error)) {
        // Not reported, but the SDK is asked for again when others wait for it.
        if (kept.length > 0) connect();
        return;
      }
      const failure = { error, mechanism, at: Date.now() / 1000, route: routePattern(win.location.pathname) };
      if (capture) capture(failure);
      else {
        kept.push(failure);
        connect();
      }
    } catch {
      // Reporting must not add a failure of its own.
    }
  };

  win.addEventListener('error', (event) => {
    report(event.error, { type: 'onerror', handled: false });
  });
  win.addEventListener('unhandledrejection', (event) => {
    report(event.reason, { type: 'onunhandledrejection', handled: false });
  });
  setReporter((error) => report(error, { type: 'react_error_boundary', handled: true }));

  const connectWhenIdle = () => {
    if (typeof win.requestIdleCallback === 'function') win.requestIdleCallback(connect);
    else win.setTimeout(connect, IDLE_FALLBACK_MS);
  };
  if (win.document.readyState === 'complete') connectWhenIdle();
  else win.addEventListener('load', connectWhenIdle, { once: true });
}
