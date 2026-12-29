import { nativeShowsDrafts } from './drafts-rule';

/**
 * Native: drafts in a development bundle or on the development/preview
 * update channel. `expo-updates` is read with `import()` so a failure to
 * load it shows no drafts rather than stopping the start.
 */
export async function readDraftSwitch(): Promise<boolean> {
  if (__DEV__) return true;
  try {
    const Updates = await import('expo-updates');
    return nativeShowsDrafts(false, Updates.channel);
  } catch {
    return false;
  }
}
