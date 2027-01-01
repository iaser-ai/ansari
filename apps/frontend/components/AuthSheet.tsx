import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  ScrollView,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useReanimatedKeyboardAnimation } from 'react-native-keyboard-controller';
import Animated, {
  FadeIn,
  ReduceMotion,
  useAnimatedStyle,
} from 'react-native-reanimated';
import { useColors } from '@/hooks/useColors';
import { useEntrance } from '@/hooks/useEntrance';
import { useScheme } from '@/hooks/useScheme';
import { fonts } from '@/constants/colors';
import { DURATION, EASE_OUT } from '@/constants/motion';
import { RADIUS, rounded } from '@/constants/radius';
import { isHovered } from '@/lib/web';
import { heading } from '@/lib/semantics';
import { useAuth } from '@/lib/auth/context';
import { AuthError, needsCode } from '@/lib/auth/api';
import { authErrorText } from '@/lib/auth/error-text';
import { StorageUnavailableError } from '@/lib/auth/errors';
import {
  offeredProviders,
  providerIds,
  type ProviderIds,
} from '@/lib/auth/providers/config';
import { prepareAppleSignIn, startAppleSignIn } from '@/lib/auth/providers/apple';
import { googleSignIn } from '@/lib/auth/providers/google';
import {
  labelScale,
  WEB_BUTTON_HEIGHT,
  WEB_BUTTONS_MAX_WIDTH,
  WEB_LABEL_SIZE,
} from '@/lib/auth/providers/web-button';
import { WAIT_LIMIT_MS, type WaitEnd } from '@/lib/auth/providers/window-return';
import type {
  ProviderIdToken,
  ProviderName,
  ProviderResult,
} from '@/lib/auth/providers/types';
import {
  closeAuthSheet,
  setAuthSheetMode,
  useAuthSheet,
  type AuthMode,
} from '@/lib/authSheet';
import { AnsariMarkBrass } from '@/components/AnsariMarkBrass';
import { AppleMark, GoogleMark } from '@/components/BrandMarks';
import { PressableScale } from '@/components/PressableScale';
import { Sheet } from '@/components/Sheet';
import { AuthCodeStep } from '@/components/AuthCodeStep';
import { Field } from '@/components/AuthField';
import { Text, useArabicRoom } from '@/components/Text';
import { t as translate, Trans, useT } from '@/lib/i18n';

// Turning between "Log in" and "Sign up" is the same card showing its
// other face: what changes fades in where it stands, nothing travels.
const FACE_ENTER = FadeIn.duration(DURATION.state)
  .easing(EASE_OUT)
  .reduceMotion(ReduceMotion.System);

type Provider = 'Apple' | 'Google';

const LABEL: Record<ProviderName, Provider> = { apple: 'Apple', google: 'Google' };

/** Section 3's line for an attempt that ended before a token existed. */
export const unavailableCopy = (provider: ProviderName) =>
  translate('auth:providerUnavailable', { provider: LABEL[provider] });

/**
 * What an attempt is busy with; one at a time, sheet-wide. `google-waiting`
 * is Google's window on the web, before any credential; `google` there is a
 * credential being posted.
 */
type Busy = null | 'email' | 'google-waiting' | ProviderName;

const WEB = Platform.OS === 'web';
/** Between the card's rows: Google's and Apple's buttons as much as the fields. */
const ROW_GAP = 12;
/** Apple's mark on the web, in the same proportion to its label as on a phone. */
const APPLE_WEB_MARK_SIZE = Math.round((WEB_LABEL_SIZE * 18) / 15.5);

/** The page's protocol on the web; Apple JS needs https. */
function pageProtocol(): string | undefined {
  return typeof window !== 'undefined' ? window.location?.protocol : undefined;
}

/**
 * The copy for a provider sign-in that failed after the token was posted.
 * The client's own copy (section 1) for `/sign-in/social`; anything after it
 * (the first `/token`, storing the session) gets a fixed line too, never a
 * server or library message.
 */
function submitFailureCopy(error: unknown): string {
  if (error instanceof AuthError) {
    if (error.endpoint === 'sign-in-social') return authErrorText(error, error.message);
    if (error.status === 429) return translate('auth:tooMany');
  }
  if (error instanceof StorageUnavailableError) return authErrorText(error, error.message);
  return translate('auth:unreachable');
}

/**
 * A button's content. On the web the labels are larger, and some languages' do
 * not fit a narrow phone: there it stays on one line and is scaled to fit, as
 * Google's button is.
 */
function ButtonContent({
  style,
  children,
}: {
  style?: StyleProp<ViewStyle>;
  children: React.ReactNode;
}) {
  const [room, setRoom] = useState(0);
  const [needed, setNeeded] = useState(0);
  if (!WEB) return <View style={style}>{children}</View>;
  return (
    <View style={styles.contentRoom} onLayout={(event) => setRoom(event.nativeEvent.layout.width)}>
      <View
        style={[style, { flexShrink: 0, transform: [{ scale: labelScale(room, needed) }] }]}
        onLayout={(event) => setNeeded(event.nativeEvent.layout.width)}
      >
        {children}
      </View>
    </View>
  );
}

/**
 * The platform's own sign-in button, in the platform's own dress — not
 * two copies of one generic button with different words on them.
 *
 * Apple (Human Interface Guidelines): a white pill with a black mark and
 * label, outlined in black by day (so it does not read as the solid
 * Log in button below it; owner, #526) and plain white at night.
 * Google (sign-in branding guidelines): the light button is white with
 * a `#747775` outline and `#1F1F1F` label; the dark one is `#131314`
 * with a `#8E918F` outline and `#E3E3E3` label; the "G" stays in full
 * colour on both.
 */
function ProviderButton({
  provider,
  onPress,
  disabled,
  busy,
}: {
  provider: Provider;
  onPress: () => void;
  disabled: boolean;
  busy: boolean;
}) {
  const t = useT();
  const dark = useScheme() === 'dark';
  const look =
    provider === 'Apple'
      ? dark
        ? { fill: '#FFFFFF', rim: '#FFFFFF', ink: '#000000' }
        : { fill: '#FFFFFF', rim: '#000000', ink: '#000000' }
      : dark
        ? { fill: '#131314', rim: '#8E918F', ink: '#E3E3E3' }
        : { fill: '#FFFFFF', rim: '#747775', ink: '#1F1F1F' };
  const label = t('auth:continueWith', { provider });
  return (
    <PressableScale
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, busy }}
      testID={`auth-${provider.toLowerCase()}`}
      style={(state) => [
        styles.provider,
        {
          backgroundColor: look.fill,
          borderColor: look.rim,
          opacity:
            disabled && !busy
              ? 0.6
              : state.pressed
                ? 0.8
                : isHovered(state)
                  ? 0.92
                  : 1,
        },
      ]}
    >
      <ButtonContent style={styles.providerContent}>
        <View style={styles.providerMark}>
          {busy ? (
            <ActivityIndicator size="small" color={look.ink} />
          ) : provider === 'Apple' ? (
            <AppleMark size={WEB ? APPLE_WEB_MARK_SIZE : 18} color={look.ink} />
          ) : (
            <GoogleMark size={18} />
          )}
        </View>
        <Text numberOfLines={WEB ? 1 : undefined} style={[styles.providerText, { color: look.ink }]}>
          {label}
        </Text>
      </ButtonContent>
    </PressableScale>
  );
}

/**
 * Lifts the bottom of the card clear of the keyboard on native.
 *
 * The sheet is anchored to the bottom edge, so growing its foot by the
 * keyboard's height carries every field above it, in step with the
 * keyboard's own animation. The safe-area pad the sheet already keeps
 * at its foot sits under the keyboard, so it is not counted twice.
 *
 * The web needs none of this: its keyboard is handled by the shell (see
 * `hooks/useKeyboard.web.ts`), and the controller's web build reports
 * no keyboard at all.
 */
function KeyboardFoot() {
  const insets = useSafeAreaInsets();
  const { height } = useReanimatedKeyboardAnimation();
  const style = useAnimatedStyle(() => ({
    height: Math.max(0, -height.value - insets.bottom),
  }));
  if (Platform.OS === 'web') return null;
  return <Animated.View style={style} />;
}

/**
 * Sign in and sign up, raised over whatever the reader was looking at
 * rather than taking them away from it.
 *
 * Built on `Sheet`, so it arrives the way every other overlay in the
 * app does: a bottom sheet with a grabber on a phone, pulled down or
 * flicked away to dismiss; a centred dialog on desktop; the same scrim,
 * the same focus trap, the same Escape.
 *
 * Mounted once by the root layout and driven by `lib/authSheet`, so the
 * account corner, the rail's footer and the `/login` / `/register`
 * links all raise this one card. "Log in" ↔ "Sign up" turns the card to
 * its other face in place — the fields keep what was typed in them.
 *
 * Apple and Google lead, above a rule that hands the rest of the card to
 * email (#466, spec section 5). Apple is first in the iOS app; everywhere
 * else, a browser on an iPhone included, Google is (owner, #526):
 *
 * - A button renders only when its provider is configured for this
 *   platform (`offeredProviders`); with none, the rule goes too.
 * - On the web, Google's own rendered button stands in for ours: Google
 *   draws it and reports only a click and a credential. Google's, Apple's and
 *   the submit button share one height there (`web-button.ts`, #532).
 * - One attempt at a time: while one is in flight every other control is
 *   disabled (closing excepted), and a second tap starts nothing. On the web
 *   an attempt starts with the click, and waiting for a provider's window
 *   ends by itself after `WAIT_LIMIT_MS` at most (#532). A result that comes
 *   after that is used only if nothing else is in flight.
 * - A cancel shows nothing; anything else shows fixed copy, never a server
 *   or library message.
 * - If the card is closed while an attempt is in flight, a result that
 *   arrives later is dropped, unless it is a session, which the auth
 *   context applies regardless.
 *
 * On success the card simply goes away and the reader is where they
 * were, as for email.
 *
 * While the service requires a proven address (#483), an email sign-up or
 * log-in can end in the code step (`AuthCodeStep`), which takes the form's
 * place. Closing the card ends it, and the next opening starts at the form.
 */
export function AuthSheet() {
  const colors = useColors();
  const t = useT();
  const mode = useAuthSheet();
  const open = mode !== null;
  const faceEnter = useEntrance(FACE_ENTER);
  const { login, register, submitProviderToken } = useAuth();
  const ids: ProviderIds = providerIds();
  const offered = offeredProviders(ids, { os: Platform.OS, protocol: pageProtocol() });

  // Held past the store clearing, so the card still has a face to show
  // while it leaves.
  const [shown, setShown] = useState<AuthMode | null>(null);
  useEffect(() => {
    if (mode) setShown(mode);
  }, [mode]);

  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [providerNote, setProviderNote] = useState<string | null>(null);
  const [googleWebUnavailable, setGoogleWebUnavailable] = useState(false);
  /** The address still to be proven, and the face it came from: the code step is up. */
  const [codeStep, setCodeStep] = useState<{ email: string; after: AuthMode } | null>(null);
  const [busy, setBusyState] = useState<Busy>(null);
  // Read synchronously by every start, so a second tap in the same frame
  // starts nothing.
  const busyRef = useRef<Busy>(null);
  const setBusy = (next: Busy) => {
    busyRef.current = next;
    setBusyState(next);
  };
  // Every attempt's own number. A provider's name cannot tell a late result
  // from a second attempt with the same provider.
  const lastAttempt = useRef(0);
  const lastApple = useRef(0);
  const begin = (next: Exclude<Busy, null>): number => {
    setBusy(next);
    return ++lastAttempt.current;
  };
  // Each time the card goes away its epoch moves on. An attempt compares
  // the epoch it started in (mirrored into `generation` for callbacks), and a
  // result for a card that is gone is dropped. Closing also frees the card
  // at once, without waiting for its exit (`reset`): reopened before then,
  // it must not stay busy for a result it will drop, or show copy for an
  // attempt that is gone.
  const [epoch, setEpoch] = useState(0);
  const generation = useRef(0);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    // Not at closing: what leaves is what was on the card.
    if (open) setCodeStep(null);
    else {
      setEpoch((value) => value + 1);
      setBusyState(null);
      setProviderNote(null);
      setGoogleWebUnavailable(false);
    }
  }
  useEffect(() => {
    generation.current = epoch;
    busyRef.current = null;
  }, [epoch]);

  // The provider scripts load only once the card is up.
  useEffect(() => {
    if (open && offered.apple) prepareAppleSignIn();
  }, [open, offered.apple]);

  // Gone means gone: the next time the card is raised it starts clean,
  // and a password never outlives the card it was typed into.
  const reset = () => {
    setShown(null);
    setFirstName('');
    setLastName('');
    setEmail('');
    setPassword('');
    setError(null);
    setProviderNote(null);
    setGoogleWebUnavailable(false);
    setBusy(null);
  };

  const isRegister = shown === 'register';
  const title = codeStep ? t('auth:confirmEmailTitle') : isRegister ? t('auth:registerTitle') : t('auth:loginTitle');
  const titleRoom = useArabicRoom({ style: styles.title, children: title });

  if (!shown) return null;

  const switchFace = () => {
    if (busyRef.current) return;
    setError(null);
    setAuthSheetMode(isRegister ? 'login' : 'register');
  };

  const submit = async () => {
    if (busyRef.current) return;
    setError(null);
    const trimmedEmail = email.trim();
    if (!trimmedEmail || !password) {
      setError(t('auth:enterEmailAndPassword'));
      return;
    }
    if (isRegister && password.length < 8) {
      setError(t('auth:passwordLength'));
      return;
    }
    const started = generation.current;
    begin('email');
    try {
      if (isRegister) {
        await register({
          email: trimmedEmail,
          password,
          firstName: firstName.trim() || undefined,
          lastName: lastName.trim() || undefined,
        });
      } else {
        await login(trimmedEmail, password);
      }
      // A late success puts away its own card, never one opened since.
      if (started === generation.current) closeAuthSheet();
    } catch (e) {
      // A card that is gone must not unlock, or mark, the one open now.
      if (started !== generation.current) return;
      if (needsCode(e)) setCodeStep({ email: trimmedEmail, after: shown });
      else setError(authErrorText(e, t('auth:unexpectedError')));
      setBusy(null);
    }
  };

  // Posts a provider's token, then closes the card. A late answer for a
  // card that is gone touches nothing here (a session is still applied by
  // the auth context).
  const submitToken = async (provider: ProviderName, idToken: ProviderIdToken, started: number) => {
    begin(provider);
    try {
      await submitProviderToken(provider, idToken);
    } catch (e) {
      if (started !== generation.current) return;
      setProviderNote(submitFailureCopy(e));
      setBusy(null);
      return;
    }
    if (started === generation.current) closeAuthSheet();
  };

  // Apple everywhere, and Google on a phone: the card's own button starts
  // the attempt and awaits the provider's result.
  const startProvider = async (provider: ProviderName) => {
    if (busyRef.current) return;
    const started = generation.current;
    setError(null);
    setProviderNote(null);
    const attempt = begin(provider);
    if (provider === 'apple') lastApple.current = attempt;
    // Apple JS answers for a closed or blocked window. Should it never answer,
    // the card is freed all the same. A phone's own sheet always answers.
    const limit = WEB
      ? setTimeout(() => {
          if (started === generation.current && attempt === lastAttempt.current) setBusy(null);
        }, WAIT_LIMIT_MS)
      : undefined;
    let result: ProviderResult;
    try {
      if (provider === 'apple') {
        result = await startAppleSignIn(ids);
      } else if (googleSignIn.kind === 'promise') {
        result = await googleSignIn.start(ids);
      } else {
        result = { kind: 'unavailable' };
      }
    } catch {
      // A provider's start never throws (`types.ts`). Should one, the card is
      // freed as for any other failure, by the rules below.
      result = { kind: 'unavailable' };
    } finally {
      clearTimeout(limit);
    }
    if (started !== generation.current) return;
    // Something else was started after the limit freed the card. Its lock is
    // not this result's to open, and a token is used only if nothing is in
    // flight. A second Apple attempt always rules this one out: Apple JS has
    // one nonce at a time.
    if (attempt !== lastAttempt.current) {
      if (result.kind !== 'token' || busyRef.current) return;
      if (provider === 'apple' && attempt !== lastApple.current) return;
    }
    if (result.kind === 'canceled') {
      setBusy(null);
      return;
    }
    if (result.kind === 'unavailable') {
      setProviderNote(unavailableCopy(provider));
      setBusy(null);
      return;
    }
    const { token, nonce, user } = result;
    setError(null);
    setProviderNote(null);
    await submitToken(provider, { token, nonce, ...(user ? { user } : {}) }, started);
  };

  // Google on the web: the card locks when Google's window is asked for, and
  // is freed when the wait ends without a credential.
  const onGoogleStart = (drawnIn: number) => {
    if (drawnIn !== generation.current || busyRef.current) return;
    setError(null);
    setProviderNote(null);
    begin('google-waiting');
  };
  const onGoogleEnd = (reason: WaitEnd, drawnIn: number) => {
    if (drawnIn !== generation.current || busyRef.current !== 'google-waiting') return;
    if (reason === 'not-opened') setProviderNote(unavailableCopy('google'));
    setBusy(null);
  };
  // Google's button gives way to a line of text, and the watcher that would
  // have ended a wait goes with it (a redraw can fail while waiting).
  const onGoogleUnavailable = (drawnIn: number) => {
    if (drawnIn !== generation.current) return;
    setGoogleWebUnavailable(true);
    if (busyRef.current === 'google-waiting') setBusy(null);
  };

  // A credential is taken while waiting, or after that wait ended if nothing
  // else is in flight. Google does not say which click it answers: one from an
  // earlier window is taken during a second wait too, as the person has just
  // finished it and its nonce is current. The button stays mounted while the
  // card leaves, so a credential is taken only while the card is open, in the
  // epoch the button was drawn for. Closing moves the epoch on, which remounts the
  // button (`key`) then, while the card is still leaving: the old instance,
  // and any popup it opened, can no longer deliver.
  const onGoogleCredential = (idToken: ProviderIdToken, drawnIn: number) => {
    if (drawnIn !== generation.current) return;
    if (busyRef.current && busyRef.current !== 'google-waiting') return;
    setError(null);
    setProviderNote(null);
    void submitToken('google', idToken, drawnIn);
  };
  const dropCredential = () => {};

  // A reset is a page, not a face of this card: it is also reached from the
  // emailed link and the legacy `/forgot-password` address (#304).
  const forgotPassword = () => {
    if (busyRef.current) return;
    closeAuthSheet();
    router.push('/forgot-password');
  };

  const locked = busy !== null;

  const titleText = (
    <Animated.Text
      key={codeStep ? 'code' : shown}
      entering={faceEnter}
      {...heading(2)}
      {...titleRoom}
      style={[styles.title, { color: colors.strongForeground }, titleRoom.style]}
    >
      {title}
    </Animated.Text>
  );

  // The code step's title scrolls with it: on a small screen, or at a large text
  // size, a title that stays leaves the code no room.
  const header = (
    <View style={styles.header}>
      <View style={styles.headerText}>
        <AnsariMarkBrass height={30} />
        {!codeStep && (
          <>
            {titleText}
            <Text style={[styles.subtitle, { color: colors.mutedForeground }]}>
              {isRegister ? t('auth:registerSubtitle') : t('auth:loginSubtitle')}
            </Text>
          </>
        )}
      </View>
      <PressableScale
        onPress={closeAuthSheet}
        hitSlop={8}
        style={(state) => [
          styles.closeButton,
          {
            backgroundColor: colors.lifted,
            opacity: state.pressed ? 0.6 : isHovered(state) ? 0.8 : 1,
          },
        ]}
        testID="auth-close"
        accessibilityRole="button"
        accessibilityLabel={t('close')}
      >
        <Feather name="x" size={17} color={colors.mutedForeground} />
      </PressableScale>
    </View>
  );

  const appleButton = offered.apple && (
    <ProviderButton
      provider="Apple"
      onPress={() => void startProvider('apple')}
      disabled={locked}
      busy={busy === 'apple'}
    />
  );

  // Google's button, with the web's busy mark kept under it.
  const googleButton = (
    <>
      {offered.google &&
        (googleSignIn.kind === 'rendered' ? (
          googleWebUnavailable ? (
            <Text
              accessibilityLiveRegion="polite"
              aria-live="polite"
              style={[styles.note, { color: colors.mutedForeground }]}
              testID="auth-google-unavailable"
            >
              {unavailableCopy('google')}
            </Text>
          ) : (
            <googleSignIn.Button
              key={epoch}
              clientId={ids.googleWebClientId ?? ''}
              disabled={locked}
              onAttemptStart={() => onGoogleStart(epoch)}
              onAttemptEnd={(reason) => onGoogleEnd(reason, epoch)}
              onCredential={
                open
                  ? (idToken) => onGoogleCredential(idToken, epoch)
                  : dropCredential
              }
              onUnavailable={() => onGoogleUnavailable(epoch)}
            />
          )
        ) : (
          <ProviderButton
            provider="Google"
            onPress={() => void startProvider('google')}
            disabled={locked}
            busy={busy === 'google'}
          />
        ))}
      {busy === 'google' && googleSignIn.kind === 'rendered' && (
        <ActivityIndicator
          color={colors.mutedForeground}
          testID="auth-google-busy"
        />
      )}
    </>
  );

  return (
    <Sheet
      open={open}
      onClose={closeAuthSheet}
      onExited={reset}
      style={styles.sheet}
      dialogStyle={styles.dialog}
      accessibilityViewIsModal
      accessibilityLabel={title}
      fitToShell
      aboveCover
      header={header}
    >
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.body}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {codeStep ? (
          <Animated.View entering={faceEnter}>
            <AuthCodeStep
              open={open}
              title={titleText}
              email={codeStep.email}
              password={password}
              after={codeStep.after}
              onSignedIn={closeAuthSheet}
              onForgotPassword={forgotPassword}
              onBack={() => setCodeStep(null)}
            />
          </Animated.View>
        ) : (
          <>
            {(offered.apple || offered.google) && (
              <>
                <View style={styles.providers}>
                  {Platform.OS === 'ios' ? (
                    <>
                      {appleButton}
                      {googleButton}
                    </>
                  ) : (
                    <>
                      {googleButton}
                      {appleButton}
                    </>
                  )}
                  {providerNote && (
                    <Text
                      accessibilityLiveRegion="polite"
                      aria-live="polite"
                      style={[styles.note, { color: colors.mutedForeground }]}
                      testID="auth-provider-note"
                    >
                      {providerNote}
                    </Text>
                  )}
                </View>

                <View style={styles.dividerRow} testID="auth-divider">
                  <View
                    style={[styles.dividerLine, { backgroundColor: colors.border }]}
                  />
                  <Text
                    style={[styles.dividerText, { color: colors.mutedForeground }]}
                  >
                    {t('auth:orContinueWithEmail')}
                  </Text>
                  <View
                    style={[styles.dividerLine, { backgroundColor: colors.border }]}
                  />
                </View>
              </>
            )}

            {isRegister && (
              <Animated.View entering={faceEnter} style={styles.nameRow}>
                <View style={styles.nameField}>
                  <Field
                    label={t('auth:firstName')}
                    value={firstName}
                    onChangeText={setFirstName}
                    autoCapitalize="words"
                    autoComplete="name-given"
                    editable={!locked}
                    testID="first-name-input"
                  />
                </View>
                <View style={styles.nameField}>
                  <Field
                    label={t('auth:lastName')}
                    value={lastName}
                    onChangeText={setLastName}
                    autoCapitalize="words"
                    autoComplete="name-family"
                    editable={!locked}
                    testID="last-name-input"
                  />
                </View>
              </Animated.View>
            )}
            <Field
              label={t('auth:email')}
              value={email}
              onChangeText={setEmail}
              autoCapitalize="none"
              autoComplete="email"
              keyboardType="email-address"
              inputMode="email"
              editable={!locked}
              testID="email-input"
            />
            <Field
              label={isRegister ? t('auth:passwordWithMinimum') : t('auth:password')}
              value={password}
              onChangeText={setPassword}
              secureTextEntry
              autoCapitalize="none"
              autoComplete={isRegister ? 'new-password' : 'current-password'}
              onSubmitEditing={submit}
              returnKeyType="go"
              editable={!locked}
              testID="password-input"
            />

            {!isRegister && (
              <PressableScale
                onPress={forgotPassword}
                disabled={locked}
                accessibilityRole="link"
                testID="auth-forgot-password"
                style={styles.forgotLink}
              >
                <Text
                  style={[styles.forgotText, { color: colors.mutedForeground }]}
                >
                  {t('auth:forgotPassword')}
                </Text>
              </PressableScale>
            )}

            {error && (
              <Text
                style={[styles.error, { color: colors.destructive }]}
                testID="auth-error"
              >
                {error}
              </Text>
            )}

            <PressableScale
              onPress={submit}
              disabled={locked}
              accessibilityRole="button"
              testID="auth-submit"
              style={(state) => [
                styles.button,
                {
                  backgroundColor: colors.primary,
                  opacity: locked ? 0.7 : state.pressed ? 0.85 : 1,
                },
              ]}
            >
              {busy === 'email' ? (
                <ActivityIndicator color={colors.primaryForeground} />
              ) : (
                <ButtonContent>
                  <Text
                    numberOfLines={WEB ? 1 : undefined}
                    style={[styles.buttonText, { color: colors.primaryForeground }]}
                  >
                    {isRegister ? t('auth:createAccount') : t('logIn')}
                  </Text>
                </ButtonContent>
              )}
            </PressableScale>

            <View style={styles.footer}>
              <PressableScale
                onPress={switchFace}
                disabled={locked}
                accessibilityRole="button"
                testID="auth-switch"
                style={styles.footerLink}
              >
                <Text
                  style={[styles.footerText, { color: colors.mutedForeground }]}
                >
                  {/* One sentence, its emphasised part a tag: a translation can
                      put the action wherever its grammar wants it. */}
                  <Trans
                    t={t}
                    i18nKey={isRegister ? 'auth:switchToLogIn' : 'auth:switchToRegister'}
                    components={[
                      <Text
                        key="action"
                        style={{
                          color: colors.foreground,
                          fontFamily: fonts.bodySemiBold,
                        }}
                      />,
                    ]}
                  />
                </Text>
              </PressableScale>
            </View>
          </>
        )}
      </ScrollView>
      <KeyboardFoot />
    </Sheet>
  );
}

const styles = StyleSheet.create({
  // A phone sheet is sized by what is in it; the scroller only gives way
  // once the sheet meets its ceiling (see `Sheet`'s `sheetCap`).
  sheet: {
    flexShrink: 1,
  },
  dialog: {
    maxWidth: 420,
    paddingHorizontal: 28,
    paddingTop: 26,
  },
  scroll: {
    flexShrink: 1,
  },
  body: {
    gap: ROW_GAP,
    paddingTop: 6,
    paddingBottom: 4,
    // Google's button has a widest size; the others keep to it (#532).
    ...(WEB ? { width: '100%', maxWidth: WEB_BUTTONS_MAX_WIDTH, alignSelf: 'center' } : null),
  },
  header: {
    flexDirection: 'row',
    alignItems: 'flex-start',
  },
  headerText: {
    flex: 1,
    alignItems: 'center',
    gap: 8,
    // Balances the close button on the right so the title sits on the
    // card's centre line, not the text column's.
    paddingStart: 30,
  },
  title: {
    fontSize: 23,
    lineHeight: 30,
    fontFamily: fonts.display,
    textAlign: 'center',
    marginTop: 2,
    // The column's full width, not the text's own (#509, the Mac's last
    // check: on Android the title drew "Welcome" of "Welcome back" in
    // full-width bounds, or nothing). With prepared text layout, Android
    // draws the layout prepared when the text was MEASURED, and picks among
    // a node's measured layouts by size alone
    // (`ParagraphShadowNode::findUsableLayout`). A title sized to its own
    // text is measured with an at-most width, so a layout wrapped at a
    // narrower pass can be drawn into the final frame. Stretched, every
    // measure is at the column's exact width, a layout's width is the
    // width it was prepared at, and the centred text looks the same.
    alignSelf: 'stretch',
  },
  subtitle: {
    fontSize: 13.5,
    lineHeight: 19,
    fontFamily: fonts.body,
    textAlign: 'center',
    maxWidth: 300,
  },
  closeButton: {
    width: 30,
    height: 30,
    alignItems: 'center',
    justifyContent: 'center',
    ...rounded(RADIUS.pill),
  },
  providers: {
    gap: ROW_GAP,
  },
  contentRoom: {
    width: '100%',
    flexDirection: 'row',
    justifyContent: 'center',
  },
  provider: {
    minHeight: WEB ? WEB_BUTTON_HEIGHT : 50,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    ...rounded(RADIUS.pill),
  },
  providerContent: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  providerMark: {
    width: WEB ? APPLE_WEB_MARK_SIZE + 2 : 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  providerText: {
    fontSize: WEB ? WEB_LABEL_SIZE : 15.5,
    fontFamily: fonts.bodyMedium,
  },
  note: {
    fontSize: 13,
    lineHeight: 18,
    fontFamily: fonts.body,
    textAlign: 'center',
  },
  dividerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginVertical: 4,
  },
  dividerLine: {
    flex: 1,
    height: StyleSheet.hairlineWidth,
  },
  dividerText: {
    fontSize: 12.5,
    fontFamily: fonts.body,
  },
  nameRow: {
    flexDirection: 'row',
    gap: 12,
  },
  nameField: {
    flex: 1,
  },
  forgotLink: {
    alignSelf: 'flex-end',
    paddingVertical: 2,
    marginTop: -4,
  },
  forgotText: {
    fontSize: 13,
    fontFamily: fonts.bodyMedium,
  },
  error: {
    fontSize: 13.5,
    lineHeight: 19,
    fontFamily: fonts.bodyMedium,
    marginTop: 2,
  },
  button: {
    minHeight: WEB ? WEB_BUTTON_HEIGHT : 50,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 4,
    ...rounded(RADIUS.md),
  },
  buttonText: {
    fontSize: WEB ? WEB_LABEL_SIZE : 15.5,
    fontFamily: fonts.bodySemiBold,
  },
  footer: {
    alignItems: 'center',
    marginTop: 2,
  },
  footerLink: {
    alignItems: 'center',
    paddingVertical: 7,
  },
  footerText: {
    fontSize: 14,
    fontFamily: fonts.body,
    textAlign: 'center',
  },
});
