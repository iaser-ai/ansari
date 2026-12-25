import { Platform } from 'react-native';
import { z } from 'zod';
import { resolveBaseUrl } from '@/lib/api/config';
import { readBinary, readChannel, type Binary } from '@/lib/app-check/binary';

/**
 * One question to `POST /api/v2/app-check` (#530): must this binary be
 * updated, could it be, and is Ansari under maintenance?
 *
 * The released app uses the same route, so its request and answer are fixed.
 * It takes no bearer, and this uses the platform's `fetch` rather than
 * `apiFetch`, which would attach a token and refresh the session on a 401.
 *
 * Every failure is the same answer, null: "not known". A caller changes
 * nothing on it, so a failed or slow check can never block the app.
 */

/** From asking to giving up, the body included. */
export const APP_CHECK_TIMEOUT_MS = 5_000;

/**
 * The EAS update channel of a store build (`eas.json`). Only these obey the
 * server's build numbers: a development, preview or local build has another
 * channel or none, and its build number means nothing to that minimum.
 */
export const STORE_CHANNEL = 'production';

const answerSchema = z.object({
  maintenance_mode: z.boolean(),
  update_available: z.boolean(),
  force_update_required: z.boolean(),
});
export type AppCheckAnswer = z.infer<typeof answerSchema>;

export type Verdict = 'maintenance' | 'update-required' | 'update-available' | 'ok';

/**
 * What an answer means for this binary. Maintenance comes first, as in the
 * released app, and holds on every channel: it is about the API this build
 * talks to, not about the build.
 */
export function verdictOf(answer: AppCheckAnswer, channel: string | null): Verdict {
  if (answer.maintenance_mode) return 'maintenance';
  if (channel !== STORE_CHANNEL) return 'ok';
  if (answer.force_update_required) return 'update-required';
  return answer.update_available ? 'update-available' : 'ok';
}

/**
 * A web page has no build to update (#419): the route wants the two version
 * fields but not their values, and without the store channel an answer can
 * only mean maintenance or nothing.
 */
const WEB: [Binary, null] = [{ version: '', build: '' }, null];

async function ask(signal: AbortSignal): Promise<Verdict | null> {
  const [binary, channel] =
    Platform.OS === 'web' ? WEB : await Promise.all([readBinary(), readChannel()]);
  if (!binary || signal.aborted) return null;
  const response = await fetch(`${resolveBaseUrl()}/api/v2/app-check`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'omit',
    body: JSON.stringify({
      platform: Platform.OS,
      native_application_version: binary.version,
      native_build_version: binary.build,
    }),
    signal,
  });
  if (!response.ok) return null;
  return verdictOf(answerSchema.parse(await response.json()), channel);
}

/** Null when the check failed, timed out, or was given up through `signal`. Never throws. */
export async function askAppCheck(signal: AbortSignal): Promise<Verdict | null> {
  const request = new AbortController();
  const stop = () => request.abort();
  signal.addEventListener('abort', stop);
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Raced as well as aborted: the limit holds even where an abort does not
  // end a body that has stalled.
  const gaveUp = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      stop();
      resolve(null);
    }, APP_CHECK_TIMEOUT_MS);
  });
  try {
    return await Promise.race([ask(request.signal), gaveUp]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
  }
}
