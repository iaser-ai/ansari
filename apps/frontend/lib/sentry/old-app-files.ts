import { File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';

/**
 * What the released 3.x app left on the phone (#534). This app installs over it
 * and has the same folders, so its Sentry files are here: reports and crashes
 * that were not sent, and recordings of conversations. The native SDK sends an
 * old iOS crash as if it were this app's. So they are deleted before it starts.
 */

/** In the cache folder, by exact name. They are the new SDK's folders too. */
const FOLDERS = Platform.OS === 'ios' ? ['io.sentry', 'SentryCrash'] : ['sentry'];

/** How the path of the cache folder ends. Elsewhere, nothing found would not mean that nothing is there. */
const CACHE = Platform.OS === 'ios' ? /\/Library\/Caches\/?$/ : /\/cache\/?$/;

/**
 * An empty file that says that it was done. In the documents folder: with it in
 * a cache, clearing that would delete this app's own waiting reports.
 */
const MARKER = 'old-sentry-files-deleted';

/** Lists the folder, so that one that cannot be read throws and does not look empty. */
const left = () => Paths.cache.list().filter(({ name }) => FOLDERS.includes(name));

/**
 * Deletes them, once, and says whether the native SDK may start. Everything here
 * is done when it returns. After a failure the next launch tries again.
 */
export function deleteOldAppFiles(): boolean {
  try {
    const marker = new File(Paths.document, MARKER);
    if (marker.exists) return true;
    if (!CACHE.test(Paths.cache.uri)) return false;
    for (const folder of left()) folder.delete();
    if (left().length > 0) return false;
    marker.create();
    return marker.exists;
  } catch {
    return false;
  }
}
