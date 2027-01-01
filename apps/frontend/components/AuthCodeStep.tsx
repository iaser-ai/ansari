import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Platform, StyleSheet, View } from 'react-native';
import { useColors } from '@/hooks/useColors';
import { fonts } from '@/constants/colors';
import { RADIUS, rounded } from '@/constants/radius';
import { touchBrowser } from '@/lib/web';
import { AuthError, needsCode } from '@/lib/auth/api';
import { CODE_LENGTH, codeDigits } from '@/lib/auth/code-digits';
import { useAuth } from '@/lib/auth/context';
import { authErrorText } from '@/lib/auth/error-text';
import { WEB_BUTTON_HEIGHT, WEB_LABEL_SIZE } from '@/lib/auth/providers/web-button';
import { Field } from '@/components/AuthField';
import { PressableScale } from '@/components/PressableScale';
import { Text } from '@/components/Text';
import { isolateText, useT } from '@/lib/i18n';

const WEB = Platform.OS === 'web';

/** The service mails one address one code a minute, and says nothing when it holds one back. */
export const RESEND_WAIT_SECONDS = 60;

/** The seconds until a new code may be asked for, and what starts them again. */
function useResendWait(): [number, () => void] {
  const [until, setUntil] = useState(() => Date.now() + RESEND_WAIT_SECONDS * 1000);
  const [seconds, setSeconds] = useState(RESEND_WAIT_SECONDS);
  useEffect(() => {
    // Read from the clock each time: a phone stops timers while the mail app is in front.
    const timer = setInterval(() => {
      const now = Math.max(0, Math.ceil((until - Date.now()) / 1000));
      setSeconds(now);
      if (now === 0) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [until]);
  const restart = () => {
    setUntil(Date.now() + RESEND_WAIT_SECONDS * 1000);
    setSeconds(RESEND_WAIT_SECONDS);
  };
  return [seconds, restart];
}

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

type Busy = null | 'confirm' | 'resend';

/**
 * The sign-in card's code step (#483): the address is still to be proven, and a
 * six-digit code was mailed to it. It stands in for the form, which holds the
 * address and the password this step signs in with.
 *
 * - "Send a new code" is the log-in made again, the only thing that has one
 *   mailed. So it can also simply sign in: another device may have proven the
 *   address, or an answer may have been lost.
 * - The code can be accepted and the log-in after it fail. A code works once,
 *   so from then on the step only logs in.
 * - Nothing is sent by itself at the sixth digit: a code allows three tries, and
 *   a slip should not cost one.
 * - Forgot password is always here. Whoever is refused, for whatever reason,
 *   gets in that way: a new password proves the address too.
 * - Once the card is closed (`open`) nothing started here signs anyone in.
 */
export function AuthCodeStep({
  open,
  title,
  email,
  password,
  after,
  onSignedIn,
  onForgotPassword,
  onBack,
}: {
  open: boolean;
  title: React.ReactNode;
  email: string;
  password: string;
  /** What brought the reader here: a new account, or a log-in that did not ask before. */
  after: 'register' | 'login';
  onSignedIn: () => void;
  onForgotPassword: () => void;
  onBack: () => void;
}) {
  const colors = useColors();
  const t = useT();
  const { login, confirmEmail } = useAuth();
  const [code, setCode] = useState('');
  const [proven, setProven] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resent, setResent] = useState(false);
  const [wait, restartWait] = useResendWait();
  const [busy, setBusyState] = useState<Busy>(null);
  // Read by every start, so a second tap in the same frame starts nothing.
  const busyRef = useRef<Busy>(null);
  const setBusy = (next: Busy) => {
    busyRef.current = next;
    setBusyState(next);
  };

  // Aborted when the card closes or this goes away. No card, no signal: nothing starts.
  const leaving = useRef<AbortController | null>(null);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    leaving.current = controller;
    return () => {
      controller.abort();
      leaving.current = null;
    };
  }, [open]);

  /** One request at a time. `signIn` resolves when somebody is signed in. */
  const run = async (kind: Exclude<Busy, null>, signIn: (signal: AbortSignal) => Promise<void>) => {
    const signal = leaving.current?.signal;
    if (!signal || busyRef.current) return;
    setError(null);
    setResent(false);
    setBusy(kind);
    let failure: unknown;
    let failed = false;
    try {
      await signIn(signal);
    } catch (e) {
      failure = e;
      failed = true;
    }
    if (signal.aborted) return;
    if (!failed) return onSignedIn();
    setBusy(null);
    if (needsCode(failure)) {
      // The address is not proven, and the service was asked for another code.
      setProven(false);
      setCode('');
      setResent(true);
      restartWait();
      return;
    }
    // Any call but the first failing means the code was accepted.
    if (kind === 'confirm' && !(failure instanceof AuthError && failure.endpoint === 'verify-email')) setProven(true);
    setError(authErrorText(failure, t('auth:unexpectedError')));
  };

  const logInAgain = (signal: AbortSignal) => login(email, password, signal);

  const confirm = () => {
    if (busyRef.current) return;
    if (proven) return void run('confirm', logInAgain);
    if (code.length < CODE_LENGTH) {
      setResent(false);
      setError(t('auth:codeIncomplete'));
      return;
    }
    void run('confirm', (signal) => confirmEmail(email, password, code, signal));
  };

  const locked = busy !== null;
  const address = { email: isolateText(email) };
  const muted = { color: colors.mutedForeground };
  const message = error ?? (resent ? t('auth:codeResent') : null);

  return (
    <View style={styles.step} testID="auth-code-step">
      {title}
      <Text style={[styles.intro, muted]} testID="auth-code-intro">
        {proven
          ? t('auth:codeConfirmed')
          : after === 'login'
            ? t('auth:codeIntroLogin', address)
            : t('auth:codeIntro', address)}
      </Text>

      {!proven && (
        <Field
          label={t('auth:codeLabel')}
          value={code}
          onChangeText={(typed) => setCode(codeDigits(typed))}
          autoComplete="one-time-code"
          keyboardType="number-pad"
          inputMode="numeric"
          // A new code pasted over a refused one replaces it.
          selectTextOnFocus
          // A phone browser raises no keyboard for a field it did not see touched,
          // and the app would make room for one.
          autoFocus={!touchBrowser}
          onSubmitEditing={confirm}
          returnKeyType="go"
          editable={!locked}
          testID="code-input"
        />
      )}

      {message && (
        <Text
          accessibilityLiveRegion="polite"
          aria-live="polite"
          style={[styles.message, { color: error ? colors.destructive : colors.foreground }]}
          testID={error ? 'auth-code-error' : 'auth-code-note'}
        >
          {message}
        </Text>
      )}

      <PressableScale
        onPress={confirm}
        disabled={locked}
        accessibilityRole="button"
        accessibilityState={{ disabled: locked, busy: busy === 'confirm' }}
        testID="auth-code-submit"
        style={(state) => [
          styles.button,
          { backgroundColor: colors.primary, opacity: locked ? 0.7 : state.pressed ? 0.85 : 1 },
        ]}
      >
        {busy === 'confirm' ? (
          <ActivityIndicator color={colors.primaryForeground} />
        ) : (
          <Text style={[styles.buttonText, { color: colors.primaryForeground }]}>
            {proven ? t('logIn') : t('auth:confirmCode')}
          </Text>
        )}
      </PressableScale>

      {!proven && (
        <>
          <PressableScale
            onPress={() => void run('resend', logInAgain)}
            disabled={locked || wait > 0}
            accessibilityRole="button"
            accessibilityState={{ disabled: locked || wait > 0, busy: busy === 'resend' }}
            testID="auth-code-resend"
            style={styles.link}
          >
            {busy === 'resend' ? (
              <ActivityIndicator size="small" color={colors.mutedForeground} />
            ) : (
              <Text style={[styles.linkText, wait > 0 ? muted : { color: colors.foreground }]}>
                {wait > 0 ? t('auth:sendNewCodeIn', { time: clock(wait) }) : t('auth:sendNewCode')}
              </Text>
            )}
          </PressableScale>
          <Text style={[styles.help, muted]}>{t('auth:codeHelp')}</Text>
        </>
      )}

      <PressableScale
        onPress={() => !busyRef.current && onForgotPassword()}
        disabled={locked}
        accessibilityRole="link"
        testID="auth-code-forgot-password"
        style={styles.link}
      >
        <Text style={[styles.linkText, { color: colors.foreground }]}>{t('auth:forgotPassword')}</Text>
      </PressableScale>
      <PressableScale
        onPress={() => !busyRef.current && onBack()}
        disabled={locked}
        accessibilityRole="button"
        testID="auth-code-back"
        style={styles.link}
      >
        <Text style={[styles.linkText, muted]}>{t('auth:useAnotherEmail')}</Text>
      </PressableScale>
    </View>
  );
}

// No fixed heights: every text here grows with the phone's text size, in the card's own scroller.
const styles = StyleSheet.create({
  step: {
    gap: 12,
  },
  intro: {
    fontSize: 14,
    lineHeight: 20,
    fontFamily: fonts.body,
    textAlign: 'center',
  },
  message: {
    fontSize: 13.5,
    lineHeight: 19,
    fontFamily: fonts.bodyMedium,
  },
  button: {
    minHeight: WEB ? WEB_BUTTON_HEIGHT : 50,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 15,
    ...rounded(RADIUS.md),
  },
  buttonText: {
    fontSize: WEB ? WEB_LABEL_SIZE : 15.5,
    fontFamily: fonts.bodySemiBold,
    textAlign: 'center',
    // The button's width, so that a word longer than that breaks.
    alignSelf: 'stretch',
  },
  link: {
    paddingVertical: 5,
  },
  linkText: {
    fontSize: 14,
    lineHeight: 20,
    fontFamily: fonts.bodyMedium,
    textAlign: 'center',
  },
  help: {
    fontSize: 13,
    lineHeight: 18,
    fontFamily: fonts.body,
    textAlign: 'center',
  },
});
