import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Text } from 'react-native';
import { router } from 'expo-router';
import { useColors } from '@/hooks/useColors';
import { useAuth } from '@/lib/auth/context';
import type { AppleLinked } from '@/lib/auth/api';
import { authApi } from '@/lib/auth/client';
import {
  APPLE_REVOKE_CLIENT,
  appleCodeOffered,
  prepareAppleCode,
  requestAppleCode,
} from '@/lib/auth/apple-code';
import { deleteWithApple, type ChoiceReason } from '@/lib/auth/delete-with-apple';
import { providerIds } from '@/lib/auth/providers/config';
import { AccountDeleteNotSentError, AccountSessionEndedError } from '@/lib/auth/errors';
import { openAuthSheet } from '@/lib/authSheet';
import { AuthPage, authPageStyles as styles } from '@/components/AuthPage';
import { PressableScale } from '@/components/PressableScale';
import { isolateText, useT } from '@/lib/i18n';

type Step = 'start' | 'confirm' | 'apple-choice' | 'deleted' | 'ended';

/**
 * How long the confirm button waits for the `apple_linked` read. Nothing
 * else bounds it: the transport (customFetch) has no timeout. Past this,
 * the read counts as unknown, and the account is deleted exactly as today.
 * A deletion is never held hostage to our own read, as it is not to Apple.
 */
export const APPLE_READ_TIMEOUT_MS = 5000;

/**
 * What the page says when disconnecting from Apple stopped short (#466,
 * spec section 5). Nothing was deleted in any of these cases.
 */
export const APPLE_CHOICE_COPY: Record<ChoiceReason, { retry: string; noRetry: string }> = {
  mismatch: {
    retry:
      "That Apple ID isn't the one linked to this account, so nothing was deleted. Try again with the Apple ID you use for Ansari, or delete your account without disconnecting it from Apple.",
    noRetry:
      "That Apple ID isn't the one linked to this account, so nothing was deleted. You can delete your account without disconnecting it from Apple.",
  },
  unavailable: {
    retry:
      "We couldn't reach Sign in with Apple, so nothing was deleted. Try again, or delete your account without disconnecting it from Apple.",
    noRetry:
      "We couldn't reach Sign in with Apple, so nothing was deleted. You can delete your account without disconnecting it from Apple.",
  },
  'rate-limited': {
    retry:
      'Too many attempts to disconnect Apple, so nothing was deleted. Wait a minute and try again, or delete your account without disconnecting it from Apple.',
    noRetry:
      'Too many attempts to disconnect Apple, so nothing was deleted. You can delete your account without disconnecting it from Apple, or come back later.',
  },
};

const NOT_CONFIRMED =
  "We couldn't confirm the deletion. If this device has been signed out, your account is gone; otherwise try again.";

/**
 * `/delete-account` (#306). The address is legacy web's, and probably the
 * deletion URL listed with the app stores, so it must make sense to anyone
 * who lands on it:
 *
 * - signed in to a real account: what is deleted, then an explicit second
 *   step (no `confirm()` dialog: it is unreliable in the web shell);
 * - a guest, or nobody: a prompt to sign in to the account to delete. A
 *   guest has nothing of its own to delete and is re-provisioned anyway.
 *
 * It is a public page (`isPublicPath`): a visitor with nothing stored (a
 * store reviewer, a mailed link) is not given a guest by opening it, so
 * while the session is still `loading` with nothing restored, the page
 * shows the sign-in prompt.
 *
 * Deleting calls apps/api (`DELETE /api/v2/users/me`, with the JWT), which
 * removes the account at apps/auth too. When the account has an Apple identity
 * and this platform has an Apple sheet (web over https, and iPhone), the
 * person first confirms with Apple once more, and apps/auth disconnects Ansari
 * from that Apple ID before the unchanged delete (#466, S10). Every answer
 * has a rule (`lib/auth/delete-with-apple.ts`). The choices this page offers
 * when it stops short are to try again or to delete without disconnecting. On success the device returns to its
 * guest; this page keeps saying the account is gone rather than turning into
 * the sign-in prompt the guest would otherwise see.
 */
export default function DeleteAccountScreen() {
  const colors = useColors();
  const t = useT();
  const { status, session, isGuest, deleteAccount, freshAccountToken, checkSession } = useAuth();
  const [step, setStep] = useState<Step>('start');
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [choice, setChoice] = useState<{ reason: ChoiceReason; canRetry: boolean } | null>(null);

  const hasRealAccount = status === 'signedIn' && !isGuest && session !== null;

  // Disconnecting from Apple (S10): whether this account has an Apple
  // identity, read once when the page opens for a real account, on a
  // platform with an Apple sheet. Unreadable counts as not linked: the
  // account is then deleted as today.
  const ids = providerIds();
  const appleOffered = APPLE_REVOKE_CLIENT !== null && appleCodeOffered(ids);
  const appleLinked = useRef<Promise<AppleLinked> | null>(null);
  // True while that read is in flight. The confirm button waits for it: the
  // tap must reach Apple's popup without a network wait in between, or the
  // browser may block the popup.
  const [checkingApple, setCheckingApple] = useState(false);
  // Apple was disconnected; a retry after a failed delete needs no new code.
  const revoked = useRef(false);
  const sessionToken = session?.sessionToken;
  useEffect(() => {
    appleLinked.current = null;
    revoked.current = false;
    if (!hasRealAccount || !appleOffered) return;
    let live = true;
    setCheckingApple(true);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const lookup = freshAccountToken()
      .then((jwt) => authApi.appleLinked(jwt))
      .catch((): AppleLinked => 'unknown');
    const bounded = Promise.race([
      lookup,
      new Promise<AppleLinked>((resolve) => {
        timer = setTimeout(() => resolve('unknown'), APPLE_READ_TIMEOUT_MS);
      }),
    ]);
    // This promise never rejects: the tap awaits it.
    const read = bounded.then(
      (linked) => {
        if (linked === 'linked') {
          // On the web, Apple JS is loaded now, so the tap opens its popup
          // without a load in between (a popup blocker would stop it). A
          // failure here keeps the linked value: the tap's own load then
          // decides (readyAppleAuth).
          try {
            prepareAppleCode();
          } catch {
            // The tap tries again.
          }
        }
        return linked;
      },
      (): AppleLinked => 'unknown',
    );
    appleLinked.current = read;
    void read.finally(() => {
      if (timer !== undefined) clearTimeout(timer);
      if (live) setCheckingApple(false);
    });
    return () => {
      live = false;
      if (timer !== undefined) clearTimeout(timer);
      setCheckingApple(false);
    };
  }, [hasRealAccount, appleOffered, sessionToken, freshAccountToken]);
  const accountName =
    [session?.firstName, session?.lastName]
      .map((part) => part?.trim())
      .filter(Boolean)
      .join(' ') || 'your account';

  const remove = async ({ skipApple = false }: { skipApple?: boolean } = {}) => {
    if (deleting) return;
    setError(null);
    setDeleting(true);
    try {
      const result = await deleteWithApple(
        {
          appleLinked: (await appleLinked.current) ?? 'not-linked',
          client: appleOffered ? APPLE_REVOKE_CLIENT : null,
          requestCode: () => requestAppleCode(ids),
          freshJwt: freshAccountToken,
          revoke: (jwt, code, client) => authApi.revokeApple(jwt, code, client),
          deleteAccount,
          checkSession,
          onRevoked: () => {
            revoked.current = true;
          },
        },
        { skipApple: skipApple || revoked.current },
      );
      if (result.kind === 'deleted') {
        setStep('deleted');
      } else if (result.kind === 'choose') {
        setChoice({ reason: result.reason, canRetry: result.canRetry });
        setStep('apple-choice');
      }
      // A cancel of Apple's sheet: nothing happened, and the page stays.
    } catch (e) {
      if (e instanceof AccountSessionEndedError) {
        setStep('ended');
      } else if (e instanceof AccountDeleteNotSentError) {
        // Nothing was sent: the account is certainly still there.
        setError(e.message);
      } else {
        // A 5xx or a lost response cannot say whether the delete committed,
        // and no raw error text belongs on this page.
        setError(NOT_CONFIRMED);
      }
    } finally {
      setDeleting(false);
    }
  };

  if (step === 'deleted') {
    return (
      <AuthPage
        documentTitle="Account deleted · Ansari"
        title="Your account has been deleted"
        subtitle="Your account and its questions are gone. You can keep using Ansari as a guest."
      >
        <Button label="Back to Ansari" onPress={() => router.replace('/')} testID="delete-done" />
      </AuthPage>
    );
  }

  if (step === 'ended') {
    return (
      <AuthPage
        documentTitle="Session ended · Ansari"
        title="Your session has ended"
        subtitle="If you already confirmed, your account is deleted. Otherwise, sign in and try again."
      >
        <Button label="Back to Ansari" onPress={() => router.replace('/')} testID="delete-ended" />
      </AuthPage>
    );
  }

  if (!hasRealAccount) {
    return (
      <AuthPage
        documentTitle="Delete your account · Ansari"
        title="Delete your account"
        subtitle="Sign in to the account you want to delete. A guest session has no account to delete."
      >
        <Button label={t('logIn')} onPress={() => openAuthSheet('login')} testID="delete-sign-in" />
      </AuthPage>
    );
  }

  return (
    <AuthPage
      documentTitle="Delete your account · Ansari"
      title="Delete your account"
      subtitle={t('account:signedInAs', { name: isolateText(accountName) })}
    >
      <Text style={[styles.note, { color: colors.foreground }]} testID="delete-what">
        Deleting your account removes it and every question you have asked, with
        its answers. It cannot be undone, and you will be signed out on every
        device.
      </Text>
      {error && (
        <Text style={[styles.error, { color: colors.destructive }]} testID="delete-error">
          {error}
        </Text>
      )}
      {step === 'apple-choice' && choice ? (
        <>
          <Text style={[styles.note, { color: colors.foreground }]} testID="delete-apple-choice">
            {choice.canRetry ? APPLE_CHOICE_COPY[choice.reason].retry : APPLE_CHOICE_COPY[choice.reason].noRetry}
          </Text>
          {choice.canRetry && (
            <Button label="Try again" busy={deleting} onPress={() => remove()} testID="delete-apple-retry" />
          )}
          <Button
            label="Delete without disconnecting Apple"
            destructive
            busy={deleting}
            onPress={() => remove({ skipApple: true })}
            testID="delete-apple-skip"
          />
          <PressableScale
            onPress={() => {
              setError(null);
              setChoice(null);
              setStep('start');
            }}
            disabled={deleting}
            accessibilityRole="button"
            testID="delete-cancel"
            style={styles.link}
          >
            <Text style={[styles.linkText, { color: colors.foreground }]}>{t('cancel')}</Text>
          </PressableScale>
        </>
      ) : step === 'start' ? (
        <Button
          label="Delete my account"
          destructive
          onPress={() => setStep('confirm')}
          testID="delete-start"
        />
      ) : (
        <>
          <Text style={[styles.note, { color: colors.foreground }]}>
            Are you sure? This is permanent.
          </Text>
          <Button
            label="Yes, delete my account"
            destructive
            busy={deleting || checkingApple}
            onPress={() => remove()}
            testID="delete-confirm"
          />
          <PressableScale
            onPress={() => {
              setError(null);
              setStep('start');
            }}
            disabled={deleting}
            accessibilityRole="button"
            testID="delete-cancel"
            style={styles.link}
          >
            <Text style={[styles.linkText, { color: colors.foreground }]}>{t('cancel')}</Text>
          </PressableScale>
        </>
      )}
    </AuthPage>
  );
}

function Button({
  label,
  onPress,
  testID,
  busy = false,
  destructive = false,
}: {
  label: string;
  onPress: () => void;
  testID: string;
  busy?: boolean;
  destructive?: boolean;
}) {
  const colors = useColors();
  const fill = destructive ? colors.destructive : colors.primary;
  const ink = destructive ? colors.destructiveForeground : colors.primaryForeground;
  return (
    <PressableScale
      onPress={onPress}
      disabled={busy}
      accessibilityRole="button"
      testID={testID}
      style={(state) => [
        styles.button,
        { backgroundColor: fill, opacity: busy ? 0.7 : state.pressed ? 0.85 : 1 },
      ]}
    >
      {busy ? (
        <ActivityIndicator color={ink} />
      ) : (
        <Text style={[styles.buttonText, { color: ink }]}>{label}</Text>
      )}
    </PressableScale>
  );
}
