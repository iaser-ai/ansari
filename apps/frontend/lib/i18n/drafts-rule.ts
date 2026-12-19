/**
 * Whether this build shows languages that are not offered yet (#499): the
 * switch that lets drafts be checked on a device before their review.
 *
 * It fails closed. There is no variable to set: a production build cannot
 * show drafts by a flag left on, only by being a development or preview
 * build, the staging web app, or a localhost dev server.
 *
 *   - Native: a development bundle, or an EAS update channel of
 *     `development` or `preview`. An empty or unknown channel shows none.
 *   - Web: a bundle built against the staging API, or a page served from
 *     localhost. Production images are built against production hosts
 *     (`scripts/check-web-env.mjs` refuses one that is not).
 */
import { DEFAULT_API_URL } from '@/lib/api/config';

export const DRAFT_CHANNELS: readonly string[] = ['development', 'preview'];

/** The staging API's host: the default the app is built against (`lib/api/config.ts`). */
export const STAGING_API_HOST = new URL(DEFAULT_API_URL).hostname;

const LOCAL_HOSTS: readonly string[] = ['localhost', '127.0.0.1', '[::1]', '::1'];

export function nativeShowsDrafts(dev: boolean, channel: string | null | undefined): boolean {
  if (dev) return true;
  return typeof channel === 'string' && DRAFT_CHANNELS.includes(channel);
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

export function webShowsDrafts(apiUrl: string, pageHost: string | null | undefined): boolean {
  if (typeof pageHost === 'string' && LOCAL_HOSTS.includes(pageHost)) return true;
  return hostOf(apiUrl) === STAGING_API_HOST;
}
