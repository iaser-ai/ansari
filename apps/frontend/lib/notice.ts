import { Alert, Platform } from 'react-native';
import { t } from '@/lib/i18n';

/**
 * Cross-platform dialogs. React Native's `Alert` is a silent no-op on
 * react-native-web, which turns informational taps into dead ends — so
 * the web branch uses the browser's own dialogs instead.
 *
 * A dialog is for a *decision*: something the reader has to answer
 * before anything else happens, or a body of text they came here to
 * read. Transient feedback — copied, sent, failed — is not a decision,
 * and blocks the reading for no reason; that goes through `toast` in
 * `lib/toast.ts` instead.
 */

export function showNotice(title: string, message: string) {
  if (Platform.OS === 'web') {
    window.alert(`${title}\n\n${message}`);
    return;
  }
  // Never the system's default button: it reads "OK" in the phone's
  // language, not the interface's (#499).
  Alert.alert(title, message, [{ text: t('ok') }]);
}

export function confirmDestructive(
  title: string,
  message: string,
  actionLabel: string,
  onConfirm: () => void,
) {
  if (Platform.OS === 'web') {
    if (window.confirm(`${title}\n\n${message}`)) {
      onConfirm();
    }
    return;
  }
  Alert.alert(title, message, [
    { text: t('cancel'), style: 'cancel' },
    { text: actionLabel, style: 'destructive', onPress: onConfirm },
  ]);
}

/**
 * A decision with a non-destructive action (#499: the restart to switch
 * language). Resolves true when the reader takes the action, false on
 * Cancel or dismissal.
 */
export function confirmAction(title: string, message: string, actionLabel: string): Promise<boolean> {
  if (Platform.OS === 'web') {
    return Promise.resolve(window.confirm(`${title}\n\n${message}`));
  }
  return new Promise((resolve) => {
    Alert.alert(
      title,
      message,
      [
        { text: t('cancel'), style: 'cancel', onPress: () => resolve(false) },
        { text: actionLabel, onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });
}
