import { Linking, Platform } from 'react-native';
import { t } from '@/lib/i18n';
import { showNotice } from '@/lib/notice';

/**
 * Ansari's page in the phone's store (#530): the store app first, its web
 * page where there is none (a simulator, a phone without Google Play). The
 * same addresses as the released app, whose store identity this app keeps.
 */
const STORE_LINKS = {
  ios: ['itms-apps://itunes.apple.com/app/id6743072108', 'https://apps.apple.com/app/id6743072108'],
  android: [
    'market://details?id=chat.ansari.app',
    'https://play.google.com/store/apps/details?id=chat.ansari.app',
  ],
} as const;

export async function openStore(): Promise<void> {
  const [app, page] = STORE_LINKS[Platform.OS === 'ios' ? 'ios' : 'android'];
  try {
    await Linking.openURL(app);
  } catch {
    try {
      await Linking.openURL(page);
    } catch {
      showNotice(t('errors:linkNotOpened'), page);
    }
  }
}
