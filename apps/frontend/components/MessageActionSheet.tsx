import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useColors } from '@/hooks/useColors';
import { fonts } from '@/constants/colors';
import { DURATION } from '@/constants/motion';
import { copyToClipboard } from '@/lib/clipboard';
import {
  closeMessageActions,
  useMessageActions,
  type MessageActionTarget,
} from '@/lib/messageActions';
import { shareContent } from '@/lib/share-content';
import { closeShareSheet, openQueuedShareSheet, queueShareSheet } from '@/lib/shareSheet';
import { toast } from '@/lib/toast';
import { PressableScale } from '@/components/PressableScale';
import { Sheet } from '@/components/Sheet';
import { answerExcerpt } from '@/components/SourcePanel';
import { Text } from '@/components/Text';
import { RADIUS, rounded } from '@/constants/radius';
import { useT } from '@/lib/i18n';

/**
 * What can be done with a message, when a reader holds it down.
 *
 * A desktop puts these under the cursor: the copy and share controls
 * appear on the answer the pointer is over. A thumb has no hover, so on
 * a phone the same three things arrive the way every other list of
 * choices in the app does — as a sheet, with the same grabber, the same
 * scrim, and the same pull-down to put it away.
 *
 * Mounted once by the root layout and driven by `lib/messageActions`,
 * because the press comes from a row inside a virtualized thread: a
 * sheet per message would be a modal in every row for the sake of the
 * one being held.
 *
 * The actions run *after* the sheet has left rather than beneath it: a
 * notice raised while a modal is still on screen is a notice behind a
 * modal. Copy and Select text wait out the length of the exit on a timer.
 * Share waits for the modal itself to be gone (`onDismissed`), because iOS
 * drops a panel raised over a modal it is still taking away.
 */
export function MessageActionSheet() {
  const colors = useColors();
  const t = useT();
  const target = useMessageActions();
  const open = target !== null;
  /** Sharing the words, once the sheet's modal is gone. */
  const shareNext = useRef<(() => void) | null>(null);

  // Held past the store clearing, so the sheet still has something to
  // draw while it leaves.
  const [current, setCurrent] = useState<MessageActionTarget | null>(null);
  useEffect(() => {
    if (!target) return;
    setCurrent(target);
    shareNext.current = null;
    // A share still waiting on the last menu's exit belongs to that menu.
    closeShareSheet();
  }, [target]);

  if (!current) return null;

  // One entry per kind of message, never a noun dropped into a sentence:
  // other languages inflect the sentence around it.
  const answer = current.kind === 'answer';

  const run = (action: () => void) => {
    closeMessageActions();
    setTimeout(action, DURATION.exit);
  };

  const copy = () =>
    run(async () => {
      if (await copyToClipboard(current.text)) {
        toast.success(answer ? t('answer:answerCopied') : t('answer:questionCopied'));
      } else {
        toast.error(answer ? t('answer:copyFailedAnswer') : t('answer:copyFailedQuestion'), {
          detail: t('answer:selectToCopy'),
        });
      }
    });

  const share = () => {
    const { kind, text, threadId } = current;
    if (threadId) {
      queueShareSheet({ kind, text, threadId });
      closeMessageActions();
      return;
    }
    closeMessageActions();
    shareNext.current = async () => {
      if ((await shareContent({ text })) === 'failed') {
        toast.error(t('answer:shareUnavailable'), {
          detail: t('answer:selectToShare'),
        });
      }
    };
  };

  const select = () =>
    run(() => {
      current.onSelectText();
      toast(t('answer:pressToSelect'), {
        detail: answer ? t('answer:selectableAnswer') : t('answer:selectableQuestion'),
      });
    });

  const header = (
    <View style={styles.header}>
      <Text style={[styles.title, { color: colors.strongForeground }]}>
        {answer ? t('answer:sheetTitleAnswer') : t('answer:sheetTitleQuestion')}
      </Text>
      <Text
        style={[styles.excerpt, { color: colors.mutedForeground }]}
        numberOfLines={2}
      >
        “{answerExcerpt(current.text)}”
      </Text>
    </View>
  );

  return (
    <Sheet
      open={open}
      onClose={closeMessageActions}
      onDismissed={() => {
        setCurrent(null);
        const share = shareNext.current;
        shareNext.current = null;
        share?.();
        openQueuedShareSheet();
      }}
      accessibilityViewIsModal
      accessibilityLabel={answer ? t('answer:actionsAnswer') : t('answer:actionsQuestion')}
      header={header}
    >
      <View style={styles.actions}>
        <Action icon="copy" id="copy" label={t('copy')} onPress={copy} />
        <Action icon="share-2" id="share" label={t('share')} onPress={share} />
        <Action icon="type" id="select-text" label={t('answer:selectText')} onPress={select} />
      </View>
    </Sheet>
  );
}

/**
 * One choice. Full width and well over a thumb's minimum, because a
 * sheet raised by a thumb is a poor place to ask for precision.
 */
function Action({
  icon,
  id,
  label,
  onPress,
}: {
  icon: React.ComponentProps<typeof Feather>['name'];
  /** The test id's stem: fixed, whatever language the label is in. */
  id: string;
  label: string;
  onPress: () => void;
}) {
  const colors = useColors();
  return (
    <PressableScale
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      testID={`message-action-${id}`}
      style={(state) => [
        styles.action,
        {
          backgroundColor: state.pressed ? colors.lifted : 'transparent',
        },
      ]}
    >
      <Feather name={icon} size={17} color={colors.mutedForeground} />
      <Text style={[styles.actionText, { color: colors.foreground }]}>
        {label}
      </Text>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  header: {
    gap: 2,
  },
  title: {
    fontSize: 19,
    fontFamily: fonts.display,
  },
  // The words the actions will act on, quoted the way the sources panel
  // quotes the answer it belongs to.
  excerpt: {
    fontSize: 12.5,
    lineHeight: 17,
    fontFamily: fonts.displayItalic,
  },
  actions: {
    paddingTop: 4,
  },
  action: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    minHeight: 52,
    paddingHorizontal: 8,
    ...rounded(RADIUS.md),
    cursor: 'pointer',
  },
  actionText: {
    fontSize: 15.5,
    fontFamily: fonts.bodyMedium,
  },
});
