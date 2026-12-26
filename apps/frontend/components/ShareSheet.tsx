import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Platform, StyleSheet, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useColors } from '@/hooks/useColors';
import { fonts } from '@/constants/colors';
import { RADIUS, rounded } from '@/constants/radius';
import { PressableScale } from '@/components/PressableScale';
import { Sheet } from '@/components/Sheet';
import { Text } from '@/components/Text';
import { announce } from '@/lib/announce';
import { createShareLink } from '@/lib/api/create-share';
import { copyToClipboard } from '@/lib/clipboard';
import { t as translate, useT } from '@/lib/i18n';
import { useAnswerStreaming } from '@/lib/i18n/busy';
import { canOpenSharePanel, shareContent } from '@/lib/share-content';
import {
  closeShareSheet,
  hostShareSheet,
  isShareOpen,
  leaveShareSheet,
  shareSheetExited,
  useShareSheet,
  type ShareTarget,
} from '@/lib/shareSheet';
import { toast } from '@/lib/toast';

/** Where making the link has got to, and for which request to share. */
type LinkState = { target: ShareTarget } & (
  | { step: 'creating' | 'failed' }
  | { step: 'ready'; url: string; problem?: 'copy' | 'share' }
);

/**
 * Sharing from a conversation (#319): the words of one answer, or a public,
 * read-only link to the whole conversation.
 *
 * The link takes two taps, one to make it and one to pass it on. A browser
 * allows the clipboard and the share panel only for a moment after a tap,
 * and making the link takes a request that can outlast it. So nothing is
 * copied or shared when the link arrives; it is shown, and each way of
 * passing it on runs straight from its own tap. The reader also sees what
 * will be public before anyone else can.
 *
 * It can be put away at any moment, from outside too. The link's state
 * belongs to one request (`target`), so a link that arrives late finds no
 * sheet to show itself in (`isShareOpen`), and the next Share starts from the choices.
 *
 * Mounted by the chat screen, the only one whose conversation is the
 * reader's own to share.
 */
export function ShareSheet({ threadId }: { threadId: string }) {
  const colors = useColors();
  const t = useT();
  const target = useShareSheet(threadId);
  const answering = useAnswerStreaming();

  // Held past the store clearing, so the sheet still has something to draw
  // while it leaves.
  const [held, setHeld] = useState<ShareTarget | null>(null);
  useEffect(() => {
    if (target) setHeld(target);
  }, [target]);
  const current = target ?? held;

  const [link, setLink] = useState<LinkState | null>(null);
  /** The request a link is being made for now, so two quick taps make one. */
  const creating = useRef<ShareTarget | null>(null);

  // Leaving the conversation takes its sheet with it.
  useEffect(() => hostShareSheet(threadId), [threadId]);

  if (!current) return null;
  const shown = link?.target === current ? link : null;

  const shareText = () => {
    const run = async () => {
      if ((await shareContent({ text: current.text })) === 'failed') {
        toast.error(translate('answer:shareUnavailable'), {
          detail: translate('answer:selectToShare'),
        });
      }
    };
    if (Platform.OS === 'web') {
      // Straight from the tap, while the browser still allows it.
      void run();
      closeShareSheet();
    } else {
      leaveShareSheet(() => void run());
    }
  };

  const createLink = async () => {
    if (creating.current === current) return;
    creating.current = current;
    setLink({ target: current, step: 'creating' });
    let next: LinkState;
    try {
      next = { target: current, step: 'ready', url: await createShareLink(current.threadId) };
    } catch {
      next = { target: current, step: 'failed' };
    }
    if (creating.current === current) creating.current = null;
    // Put away meanwhile: nothing to show, a failure included.
    if (isShareOpen(current)) setLink(next);
  };

  const copyLink = async (url: string) => {
    if (await copyToClipboard(url)) {
      if (!isShareOpen(current)) return;
      leaveShareSheet(() => toast.success(translate('answer:linkCopied')));
    } else if (isShareOpen(current)) {
      setLink({ target: current, step: 'ready', url, problem: 'copy' });
    }
  };

  const shareLink = (url: string) => {
    if (Platform.OS !== 'web') {
      leaveShareSheet(async () => {
        if ((await shareContent({ url })) === 'failed') {
          toast.error(translate('answer:shareUnavailable'));
        }
      });
      return;
    }
    void shareContent({ url }).then((outcome) => {
      if (!isShareOpen(current)) return;
      if (outcome === 'shared') closeShareSheet();
      if (outcome === 'failed') {
        setLink({ target: current, step: 'ready', url, problem: 'share' });
      }
    });
  };

  return (
    <Sheet
      open={target !== null}
      onClose={closeShareSheet}
      onDismissed={() => {
        setHeld(null);
        setLink(null);
        shareSheetExited();
      }}
      accessibilityViewIsModal
      accessibilityLabel={shown ? t('answer:linkTitle') : t('share')}
      dialogStyle={styles.dialog}
      header={
        <Text accessibilityRole="header" style={[styles.title, { color: colors.strongForeground }]}>
          {shown ? t('answer:linkTitle') : t('share')}
        </Text>
      }
    >
      {shown ? (
        <View style={styles.link}>
          <Text style={[styles.body, { color: colors.mutedForeground }]}>
            {t('answer:linkIsPublic')}
          </Text>
          <LinkBody state={shown} />
          {shown.step === 'failed' && (
            <Choice
              id="retry"
              icon="refresh-cw"
              label={t('tryAgain')}
              onPress={() => void createLink()}
            />
          )}
          {shown.step === 'ready' && (
            <View>
              <Choice
                id="copy-link"
                icon="copy"
                label={t('answer:copyLink')}
                onPress={() => void copyLink(shown.url)}
              />
              {canOpenSharePanel() && (
                <Choice
                  id="send-link"
                  icon="share-2"
                  label={t('answer:sendLink')}
                  onPress={() => shareLink(shown.url)}
                />
              )}
            </View>
          )}
        </View>
      ) : (
        <View style={styles.choices}>
          {/* Without a share panel there is nowhere to send the words; Copy already hands them over. */}
          {canOpenSharePanel() && (
            <Choice
              id="text"
              icon="align-left"
              label={
                current.kind === 'answer'
                  ? t('answer:shareThisAnswer')
                  : t('answer:shareThisQuestion')
              }
              onPress={shareText}
            />
          )}
          <Choice
            id="link"
            icon="link"
            label={t('answer:shareConversationLink')}
            detail={answering ? t('answer:linkWhileAnswering') : undefined}
            disabled={answering}
            onPress={() => void createLink()}
          />
        </View>
      )}
    </Sheet>
  );
}

/** The link, the wait for it, or why there is none. Each is also said out loud. */
function LinkBody({ state }: { state: LinkState }) {
  const colors = useColors();
  const t = useT();
  const problem =
    state.step === 'failed'
      ? t('answer:linkFailed')
      : state.step === 'ready' && state.problem === 'copy'
        ? t('answer:linkCopyFailed')
        : state.step === 'ready' && state.problem === 'share'
          ? t('answer:linkShareFailed')
          : null;
  const spoken =
    problem ?? (state.step === 'creating' ? t('answer:linkCreating') : t('answer:linkReady'));
  useEffect(() => announce(spoken), [spoken]);

  return (
    <>
      {state.step === 'creating' && (
        <View style={styles.waiting} testID="share-link-creating">
          <ActivityIndicator color={colors.primary} />
          <Text style={[styles.body, { color: colors.foreground }]}>{t('answer:linkCreating')}</Text>
        </View>
      )}
      {state.step === 'ready' && (
        <Text
          selectable
          testID="share-link-url"
          // An address reads left to right in every interface language.
          style={[
            styles.url,
            { color: colors.foreground, borderColor: colors.border, writingDirection: 'ltr' },
          ]}
        >
          {state.url}
        </Text>
      )}
      {problem && (
        <Text testID="share-link-problem" style={[styles.body, { color: colors.destructive }]}>
          {problem}
        </Text>
      )}
    </>
  );
}

function Choice({
  id,
  icon,
  label,
  detail,
  disabled = false,
  onPress,
}: {
  /** The test id's stem: fixed, whatever language the label is in. */
  id: string;
  icon: React.ComponentProps<typeof Feather>['name'];
  label: string;
  detail?: string;
  disabled?: boolean;
  onPress: () => void;
}) {
  const colors = useColors();
  return (
    <PressableScale
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={detail}
      accessibilityState={{ disabled }}
      testID={`share-${id}`}
      style={(state) => [
        styles.choice,
        { backgroundColor: state.pressed ? colors.lifted : 'transparent' },
        disabled && styles.choiceDisabled,
      ]}
    >
      <Feather name={icon} size={17} color={colors.mutedForeground} />
      <View style={styles.choiceCopy}>
        <Text style={[styles.choiceText, { color: colors.foreground }]}>{label}</Text>
        {detail ? (
          <Text style={[styles.body, { color: colors.mutedForeground }]}>{detail}</Text>
        ) : null}
      </View>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  dialog: {
    maxWidth: 420,
  },
  title: {
    fontSize: 19,
    fontFamily: fonts.display,
  },
  choices: {
    paddingTop: 4,
  },
  link: {
    gap: 12,
  },
  body: {
    fontSize: 13.5,
    lineHeight: 19,
    fontFamily: fonts.body,
  },
  waiting: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minHeight: 44,
  },
  url: {
    fontSize: 13.5,
    lineHeight: 19,
    fontFamily: fonts.body,
    borderWidth: StyleSheet.hairlineWidth,
    ...rounded(RADIUS.md),
    paddingHorizontal: 12,
    paddingVertical: 12,
  },
  choice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    minHeight: 52,
    paddingHorizontal: 8,
    paddingVertical: 8,
    ...rounded(RADIUS.md),
    cursor: 'pointer',
  },
  choiceDisabled: {
    opacity: 0.55,
  },
  choiceCopy: {
    flex: 1,
  },
  choiceText: {
    fontSize: 15.5,
    fontFamily: fonts.bodyMedium,
  },
});
