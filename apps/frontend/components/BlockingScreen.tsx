import React, { useEffect, useState } from 'react';
import { AccessibilityInfo, Platform, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AnsariWordmark } from '@/components/AnsariWordmark';
import { PressableScale } from '@/components/PressableScale';
import { Text } from '@/components/Text';
import { fonts } from '@/constants/colors';
import { RADIUS, rounded } from '@/constants/radius';
import { useColors } from '@/hooks/useColors';
import { runAppCheck, type Blocking } from '@/lib/app-check/state';
import { openStore } from '@/lib/app-check/store-link';
import { useT } from '@/lib/i18n';

/**
 * What stands in place of the app (#530): a required update, whose one way
 * on is the store, or maintenance, which closes by itself and can be asked
 * about at once. The status bar is the root layout's, which stays mounted.
 */
export function BlockingScreen({ kind }: { kind: Blocking }) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const t = useT();
  // Room above the first line for what Arabic writes over an alef, which
  // Android would otherwise clip; the margin takes the space back. On iOS the
  // shared `Text` gives it, at every text size.
  const headroom = 8 * useWindowDimensions().fontScale;
  const roomy = Platform.OS === 'ios' ? null : { paddingTop: headroom, marginTop: -headroom };
  // Only for a check the reader asked for: the 30-second one is silent.
  const [asking, setAsking] = useState(false);

  const maintenance = kind === 'maintenance';
  const title = maintenance ? t('maintenanceTitle') : t('updateRequiredTitle');
  const body = maintenance ? t('maintenanceBody') : t('updateRequiredBody');
  const label = maintenance ? (asking ? t('checkingAgain') : t('tryAgain')) : t('updateNow');

  // It arrives without a tap, so a screen reader is told.
  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(`${title}. ${body}`);
  }, [title, body]);

  const askAgain = async () => {
    setAsking(true);
    await runAppCheck();
    setAsking(false);
  };

  return (
    <View style={[styles.fill, { backgroundColor: colors.background }]} testID={`blocking-${kind}`}>
      <ScrollView
        contentContainerStyle={[
          styles.page,
          { paddingTop: insets.top + 24, paddingBottom: insets.bottom + 24 },
        ]}
      >
        <AnsariWordmark height={72} color={colors.strongForeground} />
        <View style={styles.copy}>
          <Text accessibilityRole="header" style={[styles.title, roomy, { color: colors.strongForeground }]}>
            {title}
          </Text>
          <Text style={[styles.body, roomy, { color: colors.mutedForeground }]}>{body}</Text>
        </View>
        <PressableScale
          onPress={() => void (maintenance ? askAgain() : openStore())}
          disabled={asking}
          accessibilityRole="button"
          accessibilityState={{ busy: asking, disabled: asking }}
          testID="blocking-action"
          style={(state) => [
            styles.button,
            { backgroundColor: colors.primary, opacity: asking || state.pressed ? 0.7 : 1 },
          ]}
        >
          <Text style={[styles.buttonText, { color: colors.primaryForeground }]}>{label}</Text>
        </PressableScale>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: {
    flex: 1,
  },
  page: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 28,
    gap: 28,
  },
  copy: {
    alignItems: 'center',
    gap: 10,
    maxWidth: 400,
  },
  // No fixed line heights: Android scales them less than the text, which cut
  // the last line's descenders off at the largest text sizes.
  title: {
    fontSize: 24,
    fontFamily: fonts.display,
    textAlign: 'center',
  },
  body: {
    fontSize: 16,
    fontFamily: fonts.body,
    textAlign: 'center',
  },
  button: {
    minHeight: 50,
    minWidth: 200,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
    paddingVertical: 10,
    ...rounded(RADIUS.md),
  },
  buttonText: {
    fontSize: 15.5,
    fontFamily: fonts.bodySemiBold,
    textAlign: 'center',
  },
});
