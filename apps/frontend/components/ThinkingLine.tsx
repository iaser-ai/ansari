import React, { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, {
  FadeIn,
  ReduceMotion,
  cancelAnimation,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import { AnsariMarkPulse } from '@/components/AnsariMarkPulse';
import { Text, useArabicRoom } from '@/components/Text';
import { useColors } from '@/hooks/useColors';
import { useEntrance } from '@/hooks/useEntrance';
import { useT } from '@/lib/i18n';
import { fonts } from '@/constants/colors';
import { DURATION, EASE_IN_OUT, EASE_OUT } from '@/constants/motion';
import { ANSARI_MARK_EMBLEM_HEIGHT } from '@/constants/ansariMark';
import {
  sourceProgress,
  type SourceProgress,
  type SourceState,
  type TraceEntry,
} from '@/lib/chat-trace';

// A line of status arriving: a small change in place, held back a beat
// so an answer that comes straight back never shows it at all.
const WAIT_ENTER = FadeIn.duration(DURATION.state)
  .easing(EASE_OUT)
  .delay(180)
  .reduceMotion(ReduceMotion.System);

/**
 * The waiting state sits on the paper exactly as the answer will —
 * unboxed, so nothing has to dissolve away when the text arrives. It
 * only fades in (no travel), beneath the question that prompted it.
 *
 * Drawn on both screens: it appears under the lifted question on the
 * home screen while the conversation is being created, and continues
 * into the thread. Pass `animate={false}` where it is already on screen
 * (the thread's first frame), so it does not fade in a second time.
 *
 * While the model searches, the line names every source Ansari can
 * consult — "Searching Qur'an · Hadith · Fiqh · Tafsir" — and `trace`
 * (one entry per tool call) lights each one as its search completes
 * (issue #204). The row never grows as searches pile up: a source not
 * searched stays dim, the one being searched breathes, a finished one is
 * fully inked. Only a source with nothing to show says so in words,
 * after its name: its search found nothing, or could not be made
 * (issue #585). The lead word holds at "Searching" throughout, so nothing at
 * the head of the line shifts under the reader. It is transient — shown only
 * here, while awaiting the answer, never persisted or replayed — and it
 * is not citation UI: it shows what the answer is being built FROM.
 */
export function ThinkingLine({
  animate = true,
  trace = [],
}: {
  animate?: boolean;
  trace?: TraceEntry[];
}) {
  const colors = useColors();
  const t = useT();
  const sources = sourceProgress(trace);
  const waitEnter = useEntrance(WAIT_ENTER);
  const ink = { color: colors.mutedForeground };
  return (
    <Animated.View
      entering={animate ? waitEnter : undefined}
      style={styles.row}
      accessible
      accessibilityRole="text"
      accessibilityLabel={describe(sources, t)}
      accessibilityLiveRegion="polite"
    >
      {/* Sized to the line of type it stands in, not to an icon slot:
          the mark's height is the text's own em box, so its diamond sits
          level with the ascenders and its wave with the descenders,
          and it reads as the first character of the line. */}
      <View style={styles.markSlot}>
        <AnsariMarkPulse height={MARK_HEIGHT} />
      </View>
      {/* One word per source, wrapping as words do: a single line on
          a phone at default type, a second on a narrow window or at
          larger type. Type scaling is left uncapped, as everywhere in
          the app, so at the accessibility sizes it wraps further. Separate words rather than spans of one Text,
          because a nested span cannot take an opacity of its own. */}
      <View style={styles.words}>
        <Text style={[styles.text, ink]}>{t('answer:searching')}</Text>
        {sources.map((source, i) => (
          <View key={source.key} style={styles.source}>
            {i > 0 && <Text style={[styles.text, ink, styles.dot]}>·</Text>}
            <SourceWord label={shown(source, t)} state={source.state} color={ink.color} />
          </View>
        ))}
      </View>
    </Animated.View>
  );
}

/** Not yet searched: recessive, but still legible as a name. */
const IDLE = 0.35;
/** The top of the breath while a source is being searched. */
const BREATH = 0.7;
/** Reduced motion: searching held between the two, and left there. */
const STILL_SEARCHING = 0.6;
const DONE = 1;

function SourceWord({
  label,
  state,
  color,
}: {
  label: string;
  state: SourceState;
  color: string;
}) {
  const still = useReducedMotion();
  const opacity = useSharedValue(IDLE);

  useEffect(() => {
    if (state === 'searching') {
      if (still) {
        opacity.set(STILL_SEARCHING);
        return;
      }
      // Breathes on the mark's own tempo, so the two read as one wait.
      opacity.set(
        withRepeat(
          withSequence(
            withTiming(BREATH, { duration: DURATION.enter * 2, easing: EASE_IN_OUT }),
            withTiming(IDLE, { duration: DURATION.enter * 2, easing: EASE_IN_OUT }),
          ),
          -1,
          false,
        ),
      );
      return () => cancelAnimation(opacity);
    }
    const target = state === 'idle' ? IDLE : DONE;
    opacity.set(
      still ? target : withTiming(target, { duration: DURATION.state, easing: EASE_OUT }),
    );
  }, [opacity, state, still]);

  const style = useAnimatedStyle(() => ({ opacity: opacity.get() }));
  const room = useArabicRoom({ style: styles.text, children: label });
  return (
    <Animated.Text {...room} style={[styles.text, styles.word, { color }, room.style, style]}>
      {label}
    </Animated.Text>
  );
}

/** What the row reads for a source: its name, and words only where the search has nothing to show. */
function shown(source: SourceProgress, t: ReturnType<typeof useT>): string {
  switch (source.state) {
    case 'empty':
      return t('answer:sourceEmpty', { source: source.label });
    case 'unavailable':
      return t('answer:sourceUnavailable', { source: source.label });
    default:
      return source.label;
  }
}

/** What a screen reader hears in place of the opacity steps. */
function describe(sources: SourceProgress[], t: ReturnType<typeof useT>): string {
  const said = (source: SourceProgress): string => {
    switch (source.state) {
      case 'idle':
        return t('answer:sourceIdle', { source: source.label });
      case 'searching':
        return t('answer:sourceSearching', { source: source.label });
      case 'done':
        return t('answer:sourceDone', { source: source.label });
      case 'empty':
      case 'unavailable':
        return shown(source, t);
    }
  };
  return t('answer:searchingSources', {
    list: sources.map(said).join(t('answer:searchListSeparator')),
  });
}

/**
 * The answer is still being written: the waiting mark on its own, at
 * the foot of the growing answer.
 *
 * Once the first words arrive the status line has done its job and
 * steps aside, but the answer is not finished — so the mark stays,
 * without words, where the next line will appear. It stands alone here
 * rather than as a character in a line of type, so it takes the mark's
 * standing size (the sidebar emblem's), not the status line's. It
 * arrives on the same held-back fade as the line, so an answer that
 * completes at once never shows it, and it simply goes when the answer
 * is handed over — a fading footer would leave a gap that then snaps
 * shut.
 */
export function GeneratingMark() {
  const waitEnter = useEntrance(WAIT_ENTER);
  return (
    <Animated.View entering={waitEnter} style={styles.generating}>
      <AnsariMarkPulse height={ANSARI_MARK_EMBLEM_HEIGHT} />
    </Animated.View>
  );
}

/** The status line's own size, so the mark stands as tall as the type. */
const MARK_HEIGHT = 15;
/** The status line's leading; the mark's slot matches it. */
const LINE_HEIGHT = 20;

const styles = StyleSheet.create({
  // No card: the same air the answer sits in, so the answer can simply
  // replace these words without a surface dissolving away.
  // The mark sits with the first line; a wrapped second line runs on
  // beneath the words, not beneath the mark.
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    paddingVertical: 4,
    alignSelf: 'flex-start',
  },
  // One line of type tall, so the mark centres on the first line
  // however many the words wrap to.
  markSlot: {
    height: LINE_HEIGHT,
    justifyContent: 'center',
  },
  generating: {
    paddingVertical: 4,
    alignSelf: 'flex-start',
  },
  words: {
    flexShrink: 1,
    flexDirection: 'row',
    flexWrap: 'wrap',
    columnGap: 6,
    rowGap: 2,
  },
  // A source that says more than its name may be wider than the row at
  // large type, so it wraps within itself.
  source: {
    flexShrink: 1,
    flexDirection: 'row',
    columnGap: 6,
  },
  word: {
    flexShrink: 1,
  },
  dot: {
    opacity: IDLE,
  },
  text: {
    fontSize: 15,
    lineHeight: LINE_HEIGHT,
    fontFamily: fonts.proseItalic,
  },
});
