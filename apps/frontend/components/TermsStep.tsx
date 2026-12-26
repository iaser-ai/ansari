import React, { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  BackHandler,
  Keyboard,
  Platform,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { router, usePathname } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { PressableScale } from '@/components/PressableScale';
import { InlineLink } from '@/components/ReadingPage';
import { Text } from '@/components/Text';
import { fonts } from '@/constants/colors';
import { FEEDBACK_EMAIL, TERMS } from '@/constants/legal';
import { DURATION } from '@/constants/motion';
import { RADIUS, rounded } from '@/constants/radius';
import { useColors } from '@/hooks/useColors';
import { useDesktop } from '@/hooks/useDesktop';
import { useOverlayFocus } from '@/hooks/useOverlayFocus';
import { MAX_FAILURES, useTermsStep } from '@/hooks/useTermsStep';
import { announce } from '@/lib/announce';
import { owesAgreement, recordAgreement } from '@/lib/api/terms';
import {
  actAs,
  agreeingFailed,
  beginAgreeing,
  dropQuestion,
  forgetStatus,
  foundAccount,
  isWaiting,
  letThrough,
  logInFromCard,
  lookAgain,
  noteStatus,
  notNow,
  nowAt,
  statusOf,
  useAskCard,
  useMovedQuestion,
  useStatusWanted,
  useVisitorCard,
  type Waiting,
} from '@/lib/askGate';
import { AuthError } from '@/lib/auth/api';
import { useAuth } from '@/lib/auth/context';
import { StorageUnavailableError } from '@/lib/auth/errors';
import { holderOf, jwtSub, type Holder } from '@/lib/auth/jwt-sub';
import { holdAuthSheet, isAuthSheetOpen, useAuthSheet } from '@/lib/authSheet';
import { t as translate, Trans, useT } from '@/lib/i18n';
import { openEmail } from '@/lib/link';
import { isTermsStepFreePath } from '@/lib/public-paths';
import { heading } from '@/lib/semantics';
import { closeShareSheet } from '@/lib/shareSheet';
import { setTermsCovered } from '@/lib/termsCover';
import { toast } from '@/lib/toast';

/**
 * The agreement step (#484).
 *
 * An account is asked at once. A guest, and a visitor who has no account yet,
 * are asked when they send a question, which waits meanwhile (`lib/askGate.ts`).
 * An account's step is keyed on its session token, which a token refresh does
 * not change and every change of account does. While a visitor's card is up it is
 * the only one, also once "I agree" has put a guest in place.
 */
export function TermsStepHost() {
  const { session, isGuest } = useAuth();
  const path = usePathname();
  const sheet = useAuthSheet();
  const visitor = useVisitorCard();
  const moved = useMovedQuestion();

  useLayoutEffect(() => nowAt(path), [path]);
  // On either: the sheet closes in the same moment as it signs someone in.
  useLayoutEffect(() => lookAgain(), [session, sheet]);
  useEffect(() => {
    if (moved) router.replace('/');
  }, [moved]);

  // Kept here, so it outlives the card it was met on.
  const [limited, setLimited] = useState(false);
  const limit = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(limit.current), []);
  const onLimit = (seconds: number) => {
    clearTimeout(limit.current);
    setLimited(true);
    limit.current = setTimeout(() => setLimited(false), seconds * 1_000);
  };

  if (visitor) return <VisitorStep limited={limited} onLimit={onLimit} />;
  if (!session) return null;
  return (
    <AccountStep key={session.sessionToken} accessToken={session.accessToken} isGuest={isGuest} />
  );
}

/** The step of whoever is signed in. */
function AccountStep({ accessToken, isGuest }: { accessToken: string | null; isGuest: boolean }) {
  const account = jwtSub(accessToken);
  // A session whose JWT was lost cannot be named yet. Reading its status is what
  // has one minted, so there is one by the time a card can be pressed.
  const holder = useMemo(() => (accessToken === null ? undefined : holderOf(accessToken)), [accessToken]);
  const asked = useAskCard();
  const wanted = useStatusWanted(account);
  const [initial] = useState(() => statusOf(account));
  const { status, needed, busy, failed, agree, read, forgetFailures } = useTermsStep({
    initial,
    holder,
    onGaveUp: () => {
      toast.error(translate('account:termsNotRecorded'));
      letThrough();
    },
  });

  useLayoutEffect(() => {
    if (status) noteStatus(account, status);
  }, [account, status]);
  useEffect(() => () => forgetStatus(account), [account]);

  // A question that finds the status unread has it read, also after a read
  // that failed.
  const readNow = useEffectEvent(async () => {
    if (!status && !(await read())) noteStatus(account, 'unreadable');
  });
  useEffect(() => {
    if (wanted) void readNow();
  }, [wanted]);
  useEffect(() => {
    if (!asked) forgetFailures();
  }, [asked, forgetFailures]);

  const onAgree = async () => {
    if (isAuthSheetOpen()) return;
    if (asked) {
      const question = beginAgreeing();
      if (question && !(await agree())) agreeingFailed(question);
      return;
    }
    const release = holdAuthSheet();
    await agree();
    release();
  };

  return (
    <Layer
      shown={status !== undefined && owesAgreement(status) && (asked || (needed && !isGuest))}
      whose={isGuest ? 'guest' : 'account'}
      busy={busy}
      error={failed ? 'record' : null}
      onAgree={() => void onAgree()}
    />
  );
}

/** What a failed "I agree" says. */
type Problem = 'limit' | 'fault' | 'storage' | 'record';

/** One "I agree" is over in this time, whichever of its requests is slow. */
const TRY_LIMIT_MS = 10_000;
/** How long a limit is waited out when its answer does not give a shorter time. */
const LIMIT_WAIT_SECONDS = 60;

/**
 * The step of someone who had no account when they asked. "I agree" makes the
 * device's guest, records the agreement for it, and lets the question go. The
 * ONLY place that asks for a guest to be made.
 */
function VisitorStep({ limited, onLimit }: { limited: boolean; onLimit: (seconds: number) => void }) {
  const { loginAsGuest, readStoredSession } = useAuth();
  const asked = useAskCard();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const failures = useRef(0);
  const attempt = useRef<AbortController | null>(null);
  /** The guest this card has put in place: whose agreement it records, also when tried again. */
  const guestHeld = useRef<Holder>(holderOf(null));
  useEffect(() => () => attempt.current?.abort(), []);

  /**
   * Puts the guest in place for the question. `found`: another tab has signed
   * someone in since the card came, so no guest is made and nothing is agreed to.
   */
  const makeGuest = async (question: Waiting): Promise<Problem | 'found' | null> => {
    try {
      if (await readStoredSession()) {
        foundAccount(question);
        return 'found';
      }
      const guest = await loginAsGuest();
      // Null: somebody has signed in, or started to, since the tap.
      if (guest) {
        guestHeld.current = holderOf(guest.accessToken);
        actAs(question, jwtSub(guest.accessToken));
      } else if (isWaiting(question)) dropQuestion();
      return null;
    } catch (error) {
      if (error instanceof StorageUnavailableError) return 'storage';
      if (!(error instanceof AuthError && error.status === 429)) return 'fault';
      onLimit(Math.min(error.retryAfterSeconds ?? LIMIT_WAIT_SECONDS, LIMIT_WAIT_SECONDS));
      return 'limit';
    }
  };

  /** Records the agreement, for the account the question now goes from. */
  const record = async (question: Waiting, signal: AbortSignal): Promise<Problem | null> => {
    const { settled, status } = await recordAgreement(signal, guestHeld.current);
    if (!isWaiting(question)) return null;
    // An answer that settles it lets the question go.
    if (status) noteStatus(question.account, status);
    if (settled) return null;
    failures.current += 1;
    if (failures.current < MAX_FAILURES) return 'record';
    // Our failure holds nobody up. The next question asks again.
    if (!status) noteStatus(question.account, NOT_RECORDED);
    toast.error(translate('account:termsNotRecorded'));
    letThrough(question);
    return null;
  };

  const onAgree = async () => {
    if (limited) return;
    const question = beginAgreeing();
    if (!question) return;
    const controller = new AbortController();
    attempt.current = controller;
    const timer = setTimeout(() => controller.abort(), TRY_LIMIT_MS);
    setBusy(true);
    setProblem(null);
    let met = question.account === null ? await makeGuest(question) : null;
    // This tap is not that account's agreement: `record` must not run. `busy` stays
    // set: this card has gone with its question, and a next one starts afresh.
    if (met === 'found') return clearTimeout(timer);
    if (!met && isWaiting(question)) met = await record(question, controller.signal);
    clearTimeout(timer);
    setBusy(false);
    setProblem(met);
    agreeingFailed(question);
  };

  return (
    <Layer
      shown={asked}
      whose="visitor"
      busy={busy}
      off={limited}
      error={limited ? 'limit' : problem}
      onAgree={() => void onAgree()}
    />
  );
}

const NOT_RECORDED = { current_version: TERMS.effectiveDate, accepted: false, accepted_at: null };

/** Nothing: an account's step has no way past it but its own controls. */
const stay = () => {};

/** A closing sheet's own focus trap lets go once its exit has played. */
const SHEET_GONE_MS = DURATION.exit + 100;

interface CardProps {
  /** Whom the card is for. Only an account's was not asked for by a question. */
  whose: 'account' | 'guest' | 'visitor';
  busy: boolean;
  /** "I agree" cannot be pressed for now. */
  off?: boolean;
  error: Problem | null;
  onAgree: () => void;
}

/**
 * An opaque layer over the whole app, with one card on it: the terms, "I
 * agree", and the ways out that do not need an agreement.
 *
 * A plain view rather than a `Modal`, so the sign-in sheet (which is one) can
 * open above it. While that sheet is open nothing here takes focus or a key.
 */
function Layer({ shown: wanted, ...card }: CardProps & { shown: boolean }) {
  const path = usePathname();
  const shown = wanted && !isTermsStepFreePath(path);
  const sheetOpen = useAuthSheet() !== null;
  const leave = card.whose === 'account' ? stay : notNow;

  useLayoutEffect(() => {
    if (!shown) return;
    setTermsCovered(true);
    // A share sheet on its way out has the system's own panel waiting behind
    // it (#319), which would open over the card.
    closeShareSheet();
    return () => setTermsCovered(false);
  }, [shown]);

  // The card holds the keyboard from the first moment it shows with no
  // sign-in sheet open. Taking hold moves focus, so a card that arrives under
  // the sheet waits, and one already holding stays registered beneath it.
  const [holding, setHolding] = useState(false);
  if (holding !== (shown && (holding || !sheetOpen))) setHolding(!holding);
  const overlayID = useOverlayFocus(holding, leave, { land: 'box' });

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
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      leave();
      return true;
    });
    return () => back.remove();
  }, [shown, sheetOpen, leave]);

  if (!shown) return null;
  return <Card overlayID={overlayID} {...card} />;
}

/**
 * Says a button cannot be pressed without making it `disabled`, which drops
 * keyboard focus. Written to the element: react-native-web turns the property
 * into the native attribute.
 */
function useSaysDisabled(id: string | undefined, disabled: boolean) {
  useLayoutEffect(() => {
    if (!id) return;
    const button = document.getElementById(id);
    if (disabled) button?.setAttribute('aria-disabled', 'true');
    else button?.removeAttribute('aria-disabled');
  }, [id, disabled]);
}

const problemText = (t: ReturnType<typeof useT>, problem: Problem): string => {
  switch (problem) {
    case 'limit':
      return t('auth:tooMany');
    case 'fault':
      return t('auth:unreachable');
    case 'storage':
      return t('errors:storageUnavailable');
    case 'record':
      return t('account:termsError');
  }
};

function Card({
  overlayID,
  whose,
  busy,
  off = false,
  error: problem,
  onAgree,
}: CardProps & { overlayID: string | undefined }) {
  const colors = useColors();
  const desktop = useDesktop();
  const insets = useSafeAreaInsets();
  const t = useT();
  const { logout } = useAuth();
  const title = t('account:termsTitle');
  const error = problem && problemText(t, problem);
  // A question's card answers nothing else while "I agree" is being answered.
  // An account can still log out.
  const asked = whose !== 'account';
  const locked = asked && busy;
  const id = (name: string) => overlayID && `${overlayID}-${name}`;
  useSaysDisabled(id('agree'), locked || off);
  useSaysDisabled(id('second'), locked);
  useSaysDisabled(id('not-now'), locked);
  const open = (page: '/terms' | '/privacy') => () => {
    if (!locked) router.push(page);
  };

  // iOS has no live regions; the other platforms read the error from its own.
  useEffect(() => {
    if (error && Platform.OS === 'ios') announce(error);
  }, [error]);

  const leaving = useRef(false);
  const logOut = async () => {
    if (leaving.current) return;
    leaving.current = true;
    // Home first, as the rail does: the account's thread must not stay
    // mounted once it is signed out.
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
                <InlineLink key="terms" onPress={open('/terms')} />,
                <InlineLink key="privacy" onPress={open('/privacy')} />,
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
              second tap while busy already does nothing. */}
          <PressableScale
            onPress={onAgree}
            nativeID={id('agree')}
            accessibilityRole="button"
            accessibilityLabel={t('account:termsAgree')}
            accessibilityState={{ busy, disabled: locked || off }}
            aria-busy={busy}
            testID="terms-agree"
            style={(state) => [
              styles.agree,
              {
                backgroundColor: colors.primary,
                opacity: busy || off ? 0.7 : state.pressed ? 0.85 : 1,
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
            onPress={asked ? logInFromCard : () => void logOut()}
            nativeID={id('second')}
            accessibilityRole="button"
            accessibilityState={{ disabled: locked }}
            testID={asked ? 'terms-log-in' : 'terms-log-out'}
            style={(state) => [styles.second, { opacity: locked || state.pressed ? 0.6 : 1 }]}
          >
            <Text style={[styles.secondText, { color: colors.foreground }]}>
              {asked ? t('logIn') : t('logOut')}
            </Text>
          </PressableScale>

          {asked && (
            <PressableScale
              onPress={notNow}
              nativeID={id('not-now')}
              accessibilityRole="button"
              accessibilityState={{ disabled: locked }}
              testID="terms-not-now"
              style={(state) => [styles.second, { opacity: locked || state.pressed ? 0.6 : 1 }]}
            >
              <Text style={[styles.secondText, { color: colors.mutedForeground }]}>
                {t('account:termsNotNow')}
              </Text>
            </PressableScale>
          )}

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
            {!asked && (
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
 * Room for what Arabic writes above an alef, which Android cuts off at the
 * text's box: the hamza of "أمر". The margin takes the space back. On iOS the
 * shared `Text` gives the room, and padding above a text would send a tap on
 * one of its links to the line below.
 */
const HEADROOM = Platform.OS === 'ios' ? null : { paddingTop: 8, marginTop: -8 };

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
