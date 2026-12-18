import { resolveBaseUrl } from '@/lib/api/config';
import { webShowsDrafts } from './drafts-rule';

/** Web: drafts on the staging web app (built against the staging API) or a localhost dev server. */
export async function readDraftSwitch(): Promise<boolean> {
  const pageHost = typeof window === 'undefined' ? undefined : window.location?.hostname;
  return webShowsDrafts(resolveBaseUrl(), pageHost);
}
