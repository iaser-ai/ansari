import { Platform, Share } from 'react-native';

/**
 * The platform's own share panel, and what came of it.
 *
 * Putting the panel away is not a failure, but a browser reports it as
 * one: `navigator.share` rejects with an `AbortError`. Callers get the
 * three outcomes apart, so that only a real failure is said out loud.
 */
export type ShareOutcome = 'shared' | 'dismissed' | 'failed';

export type ShareContent = { text: string } | { url: string };

/** Whether this device has a share panel at all: some desktop browsers do not. */
export function canOpenSharePanel(): boolean {
  if (Platform.OS !== 'web') return true;
  return typeof navigator !== 'undefined' && typeof navigator.share === 'function';
}

export async function shareContent(content: ShareContent): Promise<ShareOutcome> {
  try {
    const result = await Share.share(payload(content));
    // The web resolves with nothing.
    return result?.action === Share.dismissedAction ? 'dismissed' : 'shared';
  } catch (error) {
    return (error as { name?: string } | null)?.name === 'AbortError' ? 'dismissed' : 'failed';
  }
}

function payload(content: ShareContent) {
  if ('text' in content) return { message: content.text };
  // Android's panel ignores `url`; iOS and the web preview the page from it.
  return Platform.OS === 'android' ? { message: content.url } : { url: content.url };
}
