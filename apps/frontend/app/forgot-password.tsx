import React, { useState } from 'react';
import { ActivityIndicator } from 'react-native';
import { router } from 'expo-router';
import { useColors } from '@/hooks/useColors';
import { fonts } from '@/constants/colors';
import { authApi } from '@/lib/auth/client';
import { AuthError } from '@/lib/auth/api';
import { authErrorText } from '@/lib/auth/error-text';
import { openAuthSheet } from '@/lib/authSheet';
import { Field } from '@/components/AuthField';
import { AuthPage, authPageStyles as styles } from '@/components/AuthPage';
import { PressableScale } from '@/components/PressableScale';
import { Text } from '@/components/Text';
import { isolateText, t as translate, useT } from '@/lib/i18n';

/**
 * `/forgot-password` (#304): ask apps/auth for a reset email. The address
 * is legacy web's, kept because old links and the released app point here.
 *
 * The answer is the same whether or not an account holds the address
 * (apps/auth answers alike; this page must not tell them apart either), so
 * success always reads "if an account exists". Only a failure to reach
 * apps/auth, or its rate limit, is shown as an error. It is a public page
 * (`isPublicPath`): nobody has to be signed in.
 */
/**
 * apps/auth limits reset requests per address (3 an hour) and per IP; the
 * client's generic rate-limit text says "a minute", which is wrong here.
 */
function requestError(e: unknown): string {
  if (e instanceof AuthError) {
    if (e.status === 429) return translate('auth:resetTooMany');
    if (e.status === 0 || e.status >= 500) return translate('auth:resetUnreachable');
    return authErrorText(e, e.message);
  }
  return translate('auth:unexpectedError');
}

export default function ForgotPasswordScreen() {
  const colors = useColors();
  const t = useT();
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [sent, setSent] = useState(false);

  const submit = async () => {
    if (submitting) return;
    setError(null);
    const trimmed = email.trim();
    if (!trimmed) {
      setError(t('auth:enterSignUpEmail'));
      return;
    }
    setSubmitting(true);
    try {
      await authApi.requestPasswordReset(trimmed);
      setSent(true);
    } catch (e) {
      setError(requestError(e));
    } finally {
      setSubmitting(false);
    }
  };

  const backToSignIn = () => {
    openAuthSheet('login');
    router.replace('/');
  };

  return (
    <AuthPage
      documentTitle={t('auth:resetPageTitle')}
      title={t('auth:resetTitle')}
      subtitle={t('auth:forgotSubtitle')}
    >
      {sent ? (
        <Text style={[styles.note, { color: colors.foreground }]} testID="reset-request-sent">
          {t('auth:resetRequestSent', { email: isolateText(email.trim()) })}
        </Text>
      ) : (
        <>
          <Field
            label={t('auth:email')}
            value={email}
            onChangeText={setEmail}
            autoCapitalize="none"
            autoComplete="email"
            keyboardType="email-address"
            inputMode="email"
            onSubmitEditing={submit}
            returnKeyType="send"
            testID="email-input"
          />
          {error && (
            <Text style={[styles.error, { color: colors.destructive }]} testID="reset-error">
              {error}
            </Text>
          )}
          <PressableScale
            onPress={submit}
            disabled={submitting}
            accessibilityRole="button"
            testID="reset-request-submit"
            style={(state) => [
              styles.button,
              {
                backgroundColor: colors.primary,
                opacity: submitting ? 0.7 : state.pressed ? 0.85 : 1,
              },
            ]}
          >
            {submitting ? (
              <ActivityIndicator color={colors.primaryForeground} />
            ) : (
              <Text style={[styles.buttonText, { color: colors.primaryForeground }]}>
                {t('auth:sendResetLink')}
              </Text>
            )}
          </PressableScale>
        </>
      )}
      <PressableScale
        onPress={backToSignIn}
        accessibilityRole="button"
        testID="back-to-sign-in"
        style={styles.link}
      >
        <Text style={[styles.linkText, { color: colors.foreground, fontFamily: fonts.bodyMedium }]}>
          {t('auth:backToSignIn')}
        </Text>
      </PressableScale>
    </AuthPage>
  );
}
