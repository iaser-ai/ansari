import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator } from 'react-native';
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
import { Text } from '@/components/Text';
import { isolateText, t as translate, useT } from '@/lib/i18n';

type Step = 'start' | 'confirm' | 'apple-choice';
/** How a deletion is over, whoever is signed in then. */
type Ending = 'deleted' | 'ended';

/**
 * How long the confirm button waits for the `apple_linked` read. Nothing
 * else bounds it: the transport (customFetch) has no timeout. Past this,
 * the read counts as unknown, and the account is deleted exactly as today.
 * A deletion is never held hostage to our own read, as it is not to Apple.
 */
export const APPLE_READ_TIMEOUT_MS = 5000;

/**
 * What the page says when disconnecting from Apple stopped short (#466,
 * spec section 5). Nothing was deleted in any of these cases. Each text is
 * read from the catalogue when it is shown, in the language then in force.
 */
const choiceCopy = (retry: () => string, noRetry: () => string) => ({
  get retry() {
    return retry();
  },
  get noRetry() {
    return noRetry();
  },
});

export const APPLE_CHOICE_COPY: Record<ChoiceReason, { readonly retry: string; readonly noRetry: string }> = {
  mismatch: choiceCopy(
    () => translate('account:appleMismatchRetry'),
    () => translate('account:appleMismatchNoRetry'),
  ),
  unavailable: choiceCopy(
    () => translate('account:appleUnavailableRetry'),
    () => translate('account:appleUnavailableNoRetry'),
  ),
  'rate-limited': choiceCopy(
    () => translate('account:appleRateLimitedRetry'),
    () => translate('account:appleRateLimitedNoRetry'),
  ),
};

/**
 * `/delete-account` (#306). The address is legacy web's, and probably the
 * deletion URL listed with the app stores, so it must make sense to anyone
 * who lands on it:
 *
 * - signed in to a real account: what is deleted, then an explicit second
 *   step (no `confirm()` dialog: it is unreliable in the web shell);
 * - a guest, or nobody: a prompt to sign in to the account to delete. A
 *   guest has no account of its own to delete.
 *
 * It is a public page (`isPublicPath`), and often opened with nothing stored
 * (a store reviewer, a mailed link), so while the session is still `loading`
 * with nothing restored, the page shows the sign-in prompt.
 *
 * Deleting calls apps/api (`DELETE /api/v2/users/me`, with the JWT), which
 * removes the account at apps/auth too. When the account has an Apple identity
 * and this platform has an Apple sheet (web over https, and iPhone), the
 * person first confirms with Apple once more, and apps/auth disconnects Ansari
 * from that Apple ID before the unchanged delete (#466, S10). Every answer
 * has a rule (`lib/auth/delete-with-apple.ts`). The choices this page offers
 * when it stops short are to try again or to delete without disconnecting. On success the device is signed
 * out; this page keeps saying the account is gone rather than turning into the
 * sign-in prompt.
 */
export default function DeleteAccountScreen() {
  const t = useT();
  const { status, session, isGuest } = useAuth();
  const [over, setOver] = useState<{ how: Ending; sessionToken: string } | null>(null);

  const hasRealAccount = status === 'signedIn' && !isGuest && session !== null;
  // What one account's deletion ended in is not shown to another (#535). Set while
  // rendering, which React allows for this: from an effect it would show for a moment.
  if (over && hasRealAccount && session.sessionToken !== over.sessionToken) setOver(null);

  // Who was held last. A deletion may end after somebody else has come and gone:
  // that is not said to whoever is at the page then.
  const lastHeld = useRef<string | null>(null);
  useEffect(() => {
    if (session) lastHeld.current = session.sessionToken;
  }, [session]);

  const accountName =
    [session?.firstName, session?.lastName]
      .map((part) => part?.trim())
      .filter(Boolean)
      .join(' ') || t('account:yourAccount');

  if (over?.how === 'deleted') {
    return (
      <AuthPage
        documentTitle={t('account:deletedPageTitle')}
        title={t('account:deletedTitle')}
        subtitle={t('account:deletedBody')}
      >
        <Button label={t('account:backToAnsari')} onPress={() => router.replace('/')} testID="delete-done" />
      </AuthPage>
    );
  }

  if (over?.how === 'ended') {
    return (
      <AuthPage
        documentTitle={t('account:endedPageTitle')}
        title={t('account:endedTitle')}
        subtitle={t('account:endedBody')}
      >
        <Button label={t('account:backToAnsari')} onPress={() => router.replace('/')} testID="delete-ended" />
      </AuthPage>
    );
  }

  if (!hasRealAccount) {
    return (
      <AuthPage
        documentTitle={t('account:deletePageTitle')}
        title={t('account:deleteTitle')}
        subtitle={t('account:signInToDelete')}
      >
        <Button label={t('logIn')} onPress={() => openAuthSheet('login')} testID="delete-sign-in" />
      </AuthPage>
    );
  }

  return (
    <AuthPage
      documentTitle={t('account:deletePageTitle')}
      title={t('account:deleteTitle')}
      subtitle={t('account:signedInAs', { name: isolateText(accountName) })}
    >
      <Confirmation
        // Another account starts at the first step, with nothing of the last one's.
        key={session.sessionToken}
        sessionToken={session.sessionToken}
        onOver={(how) => {
          if (lastHeld.current === session.sessionToken) setOver({ how, sessionToken: session.sessionToken });
        }}
      />
    </AuthPage>
  );
}

/**
 * The steps for one account: the session that was held when it was confirmed is
 * the one everything here is asked for, to the end (#535). With another held by
 * then this is gone, and so is what its run still comes to.
 */
function Confirmation({ sessionToken, onOver }: { sessionToken: string; onOver: (how: Ending) => void }) {
  const colors = useColors();
  const t = useT();
  const { deleteAccount, freshAccountToken, checkSession } = useAuth();
  const [step, setStep] = useState<Step>('start');
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [choice, setChoice] = useState<{ reason: ChoiceReason; canRetry: boolean } | null>(null);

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
  useEffect(() => {
    appleLinked.current = null;
    revoked.current = false;
    if (!appleOffered) return;
    let live = true;
    setCheckingApple(true);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const lookup = freshAccountToken(sessionToken)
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
  }, [appleOffered, sessionToken, freshAccountToken]);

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
          freshJwt: () => freshAccountToken(sessionToken),
          revoke: (jwt, code, client) => authApi.revokeApple(jwt, code, client),
          deleteAccount: () => deleteAccount(sessionToken),
          checkSession: () => checkSession(sessionToken),
          onRevoked: () => {
            revoked.current = true;
          },
        },
        { skipApple: skipApple || revoked.current },
      );
      if (result.kind === 'deleted') {
        onOver('deleted');
      } else if (result.kind === 'choose') {
        setChoice({ reason: result.reason, canRetry: result.canRetry });
        setStep('apple-choice');
      }
      // A cancel of Apple's sheet: nothing happened, and the page stays.
    } catch (e) {
      if (e instanceof AccountSessionEndedError) {
        onOver('ended');
      } else if (e instanceof AccountDeleteNotSentError) {
        // Nothing was sent: the account is certainly still there.
        setError(t(e.copy.key));
      } else {
        // A 5xx or a lost response cannot say whether the delete committed,
        // and no raw error text belongs on this page.
        setError(t('account:notConfirmed'));
      }
    } finally {
      setDeleting(false);
    }
  };

  return (
    <>
      <Text style={[styles.note, { color: colors.foreground }]} testID="delete-what">
        {t('account:whatIsDeleted')}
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
            <Button label={t('tryAgain')} busy={deleting} onPress={() => remove()} testID="delete-apple-retry" />
          )}
          <Button
            label={t('account:deleteWithoutApple')}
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
          label={t('account:deleteMyAccount')}
          destructive
          onPress={() => setStep('confirm')}
          testID="delete-start"
        />
      ) : (
        <>
          <Text style={[styles.note, { color: colors.foreground }]}>
            {t('account:areYouSure')}
          </Text>
          <Button
            label={t('account:confirmDelete')}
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
    </>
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
