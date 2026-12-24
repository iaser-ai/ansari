import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  BackHandler,
  Keyboard,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { router, usePathname } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { PressableScale } from '@/components/PressableScale';
import { InlineLink } from '@/components/ReadingPage';
import { fonts } from '@/constants/colors';
import { FEEDBACK_EMAIL } from '@/constants/legal';
import { DURATION } from '@/constants/motion';
import { RADIUS, rounded } from '@/constants/radius';
import { useColors } from '@/hooks/useColors';
import { useDesktop } from '@/hooks/useDesktop';
import { useOverlayFocus } from '@/hooks/useOverlayFocus';
import { useTermsStep } from '@/hooks/useTermsStep';
import { announce } from '@/lib/announce';
import { useAuth } from '@/lib/auth/context';
import { openAuthSheet, useAuthSheet } from '@/lib/authSheet';
import { t as translate, Trans, useT } from '@/lib/i18n';
import { openEmail } from '@/lib/link';
import { isTermsStepFreePath } from '@/lib/public-paths';
import { heading } from '@/lib/semantics';
import { setTermsCovered } from '@/lib/termsCover';
import { toast } from '@/lib/toast';

/**
 * The agreement step (#484), once per account: keyed on the session token,
 * which a token refresh does not change and every change of account does.
 */
export function TermsStepHost() {
  const { session } = useAuth();
  if (!session) return null;
  return <TermsStep key={session.sessionToken} />;
}

/** There is no way past the step but its own controls. */
const stay = () => {};

/** A closing sheet's own focus trap lets go once its exit has played. */
const SHEET_GONE_MS = DURATION.exit + 100;

/**
 * An opaque layer over the whole app, with one card on it: the terms, "I
 * agree", and the ways out that do not need an agreement.
 *
 * A plain view rather than a `Modal`, so the sign-in sheet (which is one) can
 * open above it. While that sheet is open nothing here takes focus or a key.
 */
function TermsStep() {
  const path = usePathname();
  const { needed, busy, failed, agree } = useTermsStep({
    onGaveUp: () => toast.error(translate('account:termsNotRecorded')),
  });
  const shown = needed && !isTermsStepFreePath(path);
  const sheetOpen = useAuthSheet() !== null;

  useLayoutEffect(() => {
    if (!shown) return;
    setTermsCovered(true);
    return () => setTermsCovered(false);
  }, [shown]);

  // The card holds the keyboard from the first moment it shows with no
  // sign-in sheet open. Taking hold moves focus, so a card that arrives under
  // the sheet waits, and one already holding stays registered beneath it.
  const [holding, setHolding] = useState(false);
  if (holding !== (shown && (holding || !sheetOpen))) setHolding(!holding);
  const overlayID = useOverlayFocus(holding, stay, { land: 'box' });

  // A sheet that was closing as the card took hold has pulled focus back into
  // itself, and drops it when it goes.
  useEffect(() => {
    if (!overlayID || !holding || sheetOpen) return;
    const timer = setTimeout(() => {
      const card = document.getElementById(overlayID);
      if (!card || card.contains(document.activeElement)) return;
      card.focus();
    }, SHEET_GONE_MS);
    return () => clearTimeout(timer);
  }, [overlayID, holding, sheetOpen]);

  useEffect(() => {
    if (Platform.OS === 'web' || !shown || sheetOpen) return;
    Keyboard.dismiss();
    if (Platform.OS !== 'android') return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => true);
    return () => back.remove();
  }, [shown, sheetOpen]);

  if (!shown) return null;
  return <Card overlayID={overlayID} busy={busy} failed={failed} onAgree={() => void agree()} />;
}

function Card({
  overlayID,
  busy,
  failed,
  onAgree,
}: {
  overlayID: string | undefined;
  busy: boolean;
  failed: boolean;
  onAgree: () => void;
}) {
  const colors = useColors();
  const desktop = useDesktop();
  const insets = useSafeAreaInsets();
  const t = useT();
  const { isGuest, logout } = useAuth();
  const title = t('account:termsTitle');
  const error = failed ? t('account:termsError') : null;

  // iOS has no live regions; the other platforms read the error from its own.
  useEffect(() => {
    if (error && Platform.OS === 'ios') announce(error);
  }, [error]);

  const leaving = useRef(false);
  const logOut = async () => {
    if (leaving.current) return;
    leaving.current = true;
    // Home first, as the rail does: the account's thread must not stay
    // mounted for the guest.
    router.replace('/');
    try {
      await logout();
    } finally {
      leaving.current = false;
    }
  };

  return (
    <View
      style={[styles.cover, { backgroundColor: colors.background }]}
      accessibilityViewIsModal
      testID="terms-cover"
    >
      <ScrollView
        contentContainerStyle={[
          styles.page,
          { paddingTop: insets.top + 24, paddingBottom: insets.bottom + 24 },
        ]}
        keyboardShouldPersistTaps="handled"
      >
        <View
          nativeID={overlayID}
          {...(Platform.OS === 'web'
            ? { role: 'dialog', 'aria-modal': true, 'aria-labelledby': `${overlayID}-title` }
            : null)}
          style={[styles.card, { backgroundColor: colors.sheet, borderColor: colors.border }]}
          testID="terms-card"
        >
          <Text
            {...heading(2)}
            nativeID={overlayID && `${overlayID}-title`}
            style={[styles.title, { color: colors.strongForeground }]}
          >
            {title}
          </Text>
          <Text style={[styles.sentence, { color: colors.foreground }]} testID="terms-sentence">
            <Trans
              t={t}
              i18nKey="account:termsSentence"
              components={[
                <InlineLink key="terms" onPress={() => router.push('/terms')} />,
                <InlineLink key="privacy" onPress={() => router.push('/privacy')} />,
              ]}
            />
          </Text>

          {error && (
            <Text
              accessibilityLiveRegion="polite"
              aria-live="polite"
              style={[styles.error, { color: colors.destructive }]}
              testID="terms-error"
            >
              {error}
            </Text>
          )}

          {/* Never `disabled`: a disabled button drops keyboard focus, and a
              second tap while busy already does nothing (`useTermsStep`). */}
          <PressableScale
            onPress={onAgree}
            accessibilityRole="button"
            accessibilityLabel={t('account:termsAgree')}
            accessibilityState={{ busy }}
            aria-busy={busy}
            testID="terms-agree"
            style={(state) => [
              styles.agree,
              {
                backgroundColor: colors.primary,
                opacity: busy ? 0.7 : state.pressed ? 0.85 : 1,
              },
            ]}
          >
            {busy ? (
              <ActivityIndicator color={colors.primaryForeground} />
            ) : (
              <Text style={[styles.agreeText, { color: colors.primaryForeground }]}>
                {t('account:termsAgree')}
              </Text>
            )}
          </PressableScale>

          <PressableScale
            onPress={isGuest ? () => openAuthSheet('login') : () => void logOut()}
            accessibilityRole="button"
            testID={isGuest ? 'terms-log-in' : 'terms-log-out'}
            style={(state) => [styles.second, { opacity: state.pressed ? 0.6 : 1 }]}
          >
            <Text style={[styles.secondText, { color: colors.foreground }]}>
              {isGuest ? t('logIn') : t('logOut')}
            </Text>
          </PressableScale>

          <View style={[styles.footer, desktop && styles.footerDesktop]} testID="terms-footer">
            <Text style={[styles.footerText, { color: colors.mutedForeground }]}>
              <Trans
                t={t}
                i18nKey="account:termsQuestions"
                values={{ email: FEEDBACK_EMAIL }}
                components={[
                  <InlineLink
                    key="email"
                    onPress={() => void openEmail(FEEDBACK_EMAIL)}
                    label={t('about:emailAddress', { address: FEEDBACK_EMAIL })}
                  />,
                ]}
              />
            </Text>
            {/* A guest has no account of its own to delete. */}
            {!isGuest && (
              <>
                {desktop && (
                  <Text aria-hidden style={[styles.footerText, { color: colors.mutedForeground }]}>
                    ·
                  </Text>
                )}
                <PressableScale
                  onPress={() => router.push('/delete-account')}
                  accessibilityRole="link"
                  hitSlop={8}
                  testID="terms-delete-account"
                  style={(state) => ({ opacity: state.pressed ? 0.6 : 1 })}
                >
                  <Text
                    style={[
                      styles.footerText,
                      styles.deleteText,
                      { color: colors.mutedForeground },
                    ]}
                  >
                    {t('sidebar:deleteAccount')}
                  </Text>
                </PressableScale>
              </>
            )}
          </View>
        </View>
      </ScrollView>
    </View>
  );
}

/**
 * iOS clips a text at its box, and a fixed line height leaves the first line
 * no room for what Arabic writes above an alef: the hamza of "أمر" was cut
 * off. The padding gives it room and the margin takes the space back.
 */
const HEADROOM = { paddingTop: 8, marginTop: -8 };

const styles = StyleSheet.create({
  // Over the rail (30) and under the notices (1000).
  cover: {
    ...StyleSheet.absoluteFill,
    zIndex: 500,
  },
  page: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 20,
  },
  card: {
    width: '100%',
    maxWidth: 440,
    borderWidth: 1,
    padding: 28,
    gap: 16,
    ...rounded(RADIUS.xl),
  },
  title: {
    ...HEADROOM,
    fontSize: 23,
    lineHeight: 30,
    fontFamily: fonts.display,
    textAlign: 'center',
  },
  sentence: {
    ...HEADROOM,
    fontSize: 15,
    lineHeight: 23,
    fontFamily: fonts.body,
    textAlign: 'center',
  },
  error: {
    fontSize: 13.5,
    lineHeight: 19,
    fontFamily: fonts.bodyMedium,
    textAlign: 'center',
  },
  agree: {
    minHeight: 50,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 4,
    paddingHorizontal: 12,
    paddingVertical: 8,
    ...rounded(RADIUS.md),
  },
  agreeText: {
    fontSize: 15.5,
    fontFamily: fonts.bodySemiBold,
    textAlign: 'center',
  },
  second: {
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondText: {
    fontSize: 15,
    fontFamily: fonts.bodyMedium,
    textAlign: 'center',
  },
  footer: {
    alignItems: 'center',
    gap: 8,
  },
  footerDesktop: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
  },
  footerText: {
    ...HEADROOM,
    fontSize: 13,
    lineHeight: 19,
    fontFamily: fonts.body,
    textAlign: 'center',
  },
  deleteText: {
    textDecorationLine: 'underline',
  },
});
