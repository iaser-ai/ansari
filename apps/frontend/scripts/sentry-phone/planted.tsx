// For check-sentry-phone.mjs only (#534). It is put into a throwaway copy of
// the app, never into the app: deliberate JavaScript failures that carry
// private text. The script says which, over HTTP.
import * as Sentry from '@sentry/react-native';
import { useEffect, useState } from 'react';

import { planServer } from './planted-start';
import { MARKERS } from '@/tests/fixtures/sentry-markers';

interface Plan {
  /** Send events as the SDK made them. */
  noscrub?: boolean;
  markers?: boolean;
  failures: string[];
}

/** Read by the changed copy of phone-client.ts, when an event is made. */
const shared = globalThis as { plantedPlan?: Plan; plantedBreak?: (error: Error) => void };

const MESSAGE = `${MARKERS.question}\n    at ${MARKERS.refreshToken} (/Users/${MARKERS.nonce}/file.js:1:1)`;

/** With private text in the name, the code and the cause too. */
function carrying(error: Error): Error {
  error.name = MARKERS.email;
  error.cause = new TypeError(MARKERS.answer);
  return Object.assign(error, { code: MARKERS.accessToken });
}

// Each error is made at a place of its own: two from one place are one failure.
const FAILURES: Record<string, () => void> = {
  error: () => void setTimeout(() => { throw carrying(new Error(MESSAGE)); }),
  rejection: () => void Promise.reject(carrying(new Error(MESSAGE))),
  boundary: () => shared.plantedBreak?.(carrying(new Error(MESSAGE))),
  // One that the lists know, with a code.
  known: () => void Promise.reject(Object.assign(new RangeError(MARKERS.question), { code: 'INVALID_TOKEN' })),
  string: () => void Promise.reject(MARKERS.question),
  throwing: () =>
    void Promise.reject(
      new Proxy({}, { get: () => { throw new Error(MARKERS.question); }, has: () => { throw new Error(MARKERS.question); } }),
    ),
  repeat: () => {
    for (let i = 0; i < 100; i += 1) void Promise.reject(new EvalError(MARKERS.question));
  },
  thirty: () => {
    for (let i = 0; i < 30; i += 1) {
      void Promise.reject(Object.assign(new URIError(MARKERS.question), { code: `PLANTED_${String.fromCharCode(65 + (i % 26))}${i < 26 ? 'A' : 'B'}` }));
    }
  },
};

/** Stands inside the app's own ErrorBoundary. */
export function PlantedBreak(): null {
  const [error, setError] = useState<Error | null>(null);
  useEffect(() => {
    shared.plantedBreak = setError;
  }, []);
  if (error) throw error;
  return null;
}

async function start(): Promise<void> {
  const plan = (await (await fetch(`${planServer()}/plan`)).json()) as Plan;
  shared.plantedPlan = plan;
  if (plan.markers) {
    Object.values(MARKERS).forEach((marker, index) => Sentry.setTag(`js${index}`, marker));
    Sentry.setUser({ id: MARKERS.question, email: MARKERS.email });
    Sentry.setExtra('planted', Object.values(MARKERS).join(' '));
    Sentry.addBreadcrumb({ message: MARKERS.answer });
  }
  for (const failure of plan.failures) {
    // It closes the app, and Hermes waits two seconds before it calls most
    // rejections unhandled.
    if (failure === 'error') await new Promise((resolve) => setTimeout(resolve, 2500));
    FAILURES[failure]();
  }
}

// Once the app is on screen.
setTimeout(() => void start(), 1500);
