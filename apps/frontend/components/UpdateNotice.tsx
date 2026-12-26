import React, { useEffect } from 'react';
import { AccessibilityInfo, StyleSheet, View, type ViewStyle } from 'react-native';
import { usePathname } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { PressableScale } from '@/components/PressableScale';
import { Text } from '@/components/Text';
import { fonts } from '@/constants/colors';
import { NOTICE_INSET, noticeTop } from '@/constants/layout';
import { RADIUS, rounded } from '@/constants/radius';
import { useColors } from '@/hooks/useColors';
import { declineUpdate, useAppCheckState } from '@/lib/app-check/state';
import { openStore } from '@/lib/app-check/store-link';
import { useT } from '@/lib/i18n';
import { phoneTopOf } from '@/lib/public-paths';

/**
 * The offer of an update that is not required (#530): once per start of the
 * app, until it is taken or put off.
 *
 * Not a toast. Toasts stand above everything in the root, and this must stay
 * under anything that covers the app, so it is part of the app's own frame:
 * over the page and the account corner, under the open rail.
 *
 * It shows on the public pages too (`isPublicPath`), where the rail and the
 * account corner are left out: those are the viewer's own threads and
 * identity, while this is about the app they have installed.
 */
export function UpdateNotice() {
  const { offerUpdate } = useAppCheckState();
  return offerUpdate ? <Offer /> : null;
}

/** It cannot scroll, so its text stops growing before the buttons leave a small screen. */
const MAX_TEXT_SCALE = 2;

function Offer() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const path = usePathname();
  const t = useT();
  const title = t('updateAvailableTitle');
  const body = t('updateAvailableBody');

  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(`${title}. ${body}`);
  }, [title, body]);

  return (
    <View
      style={[styles.host, { top: noticeTop(phoneTopOf(path), insets.top) }]}
      pointerEvents="box-none"
      testID="update-notice"
    >
      <View
        style={[
          styles.card,
          {
            backgroundColor: colors.sheet,
            borderColor: colors.border,
            boxShadow: `0 14px 34px ${colors.shadowTint}`,
          } as ViewStyle,
        ]}
      >
        <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_TEXT_SCALE} style={[styles.title, { color: colors.strongForeground }]}>
          {title}
        </Text>
        <Text maxFontSizeMultiplier={MAX_TEXT_SCALE} style={[styles.body, { color: colors.mutedForeground }]}>{body}</Text>
        <View style={styles.actions}>
          <PressableScale
            onPress={declineUpdate}
            accessibilityRole="button"
            testID="update-later"
            style={(state) => [styles.action, { opacity: state.pressed ? 0.6 : 1 }]}
          >
            <Text maxFontSizeMultiplier={MAX_TEXT_SCALE} style={[styles.actionText, { color: colors.mutedForeground }]}>
              {t('updateLater')}
            </Text>
          </PressableScale>
          <PressableScale
            onPress={() => {
              declineUpdate();
              void openStore();
            }}
            accessibilityRole="button"
            testID="update-now"
            style={(state) => [
              styles.action,
              { backgroundColor: colors.primary, opacity: state.pressed ? 0.7 : 1 },
            ]}
          >
            <Text maxFontSizeMultiplier={MAX_TEXT_SCALE} style={[styles.actionText, { color: colors.primaryForeground }]}>
              {t('updateNow')}
            </Text>
          </PressableScale>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  // Over the page and its corners (25 at most), under the open rail (29).
  host: {
    position: 'absolute',
    start: NOTICE_INSET,
    end: NOTICE_INSET,
    alignItems: 'center',
    zIndex: 26,
  },
  card: {
    width: '100%',
    maxWidth: 420,
    padding: 16,
    gap: 6,
    borderWidth: StyleSheet.hairlineWidth,
    ...rounded(RADIUS.lg),
  },
  // No fixed line heights, as in BlockingScreen.
  title: {
    fontSize: 15.5,
    fontFamily: fonts.displayMedium,
  },
  body: {
    fontSize: 13.5,
    fontFamily: fonts.body,
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    gap: 8,
    marginTop: 6,
  },
  action: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: 16,
    ...rounded(RADIUS.md),
  },
  actionText: {
    fontSize: 14,
    fontFamily: fonts.bodySemiBold,
  },
});
