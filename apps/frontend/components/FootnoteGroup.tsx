import React, { useMemo, useState } from 'react';
import { StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useColors } from '@/hooks/useColors';
import { isolateText, useT } from '@/lib/i18n';
import { fonts } from '@/constants/colors';
import { withAlpha } from '@/lib/color';
import { isHovered } from '@/lib/web';
import { PressableScale } from '@/components/PressableScale';
import { toSuperscript } from '@/components/CitationChip';
import { Text } from '@/components/Text';
import {
  FOOTNOTE_ROWS_SHOWN,
  foldAt,
  footnoteLabel,
  type FootnoteGroup as Group,
} from '@/lib/footnote-groups';
import type { Citation } from '@/lib/api';
import { RADIUS, rounded } from '@/constants/radius';

const PILL_MIN_HEIGHT = 44;
const PILL_GAP = 8;
/**
 * Three rows of one-line pills: the fold to hold before the pills have
 * been measured, so a long group mounts folded instead of drawing every
 * pill for a frame and then snapping shut under the reader.
 */
const UNMEASURED_FOLD =
  FOOTNOTE_ROWS_SHOWN * PILL_MIN_HEIGHT + (FOOTNOTE_ROWS_SHOWN - 1) * PILL_GAP;

/**
 * One kind of source at the foot of an answer — a heading, and its pills
 * side by side (issue #194).
 *
 * Past three rows the group folds, and says how much it is holding back.
 * The fold is measured, not counted: how many pills fit on a row depends
 * on the width of the column and of each reference, so the pills are all
 * laid out and the group is clipped at the top of its fourth row. The
 * pills below the fold stay mounted — that is what lets them be measured
 * — so they are taken out of the focus order and the accessibility tree
 * while they are out of sight.
 */
export function FootnoteGroup({
  group,
  onOpen,
}: {
  group: Group;
  onOpen: (citation: Citation) => void;
}) {
  const colors = useColors();
  const [tops, setTops] = useState<Record<string, number>>({});
  const [expanded, setExpanded] = useState(false);

  const measured = group.citations.every((c) => tops[c.id] !== undefined);
  const fold = useMemo(
    () =>
      measured ? foldAt(group.citations.map((c) => tops[c.id]!)) : null,
    [measured, group.citations, tops],
  );
  /** The top of the first hidden row, while the group is folded. */
  const foldTop = !expanded && fold ? fold.top : null;

  const onPillLayout = (id: string) => (event: LayoutChangeEvent) => {
    const { y } = event.nativeEvent.layout;
    setTops((prev) => (prev[id] === y ? prev : { ...prev, [id]: y }));
  };

  return (
    <View style={styles.group} testID={`footnote-group-${group.kind}`}>
      <Text
        style={[styles.heading, { color: colors.mutedForeground }]}
        accessibilityRole="header"
      >
        {group.label}
      </Text>
      <View
        style={[
          // Clipped only while it holds a fold, and then at the ring of the
          // first hidden row and not at the last shown one: the marks Arabic
          // draws under a line can reach out of a pill (#576).
          foldTop !== null
            ? { overflow: 'hidden', height: foldTop - 1, marginBottom: 1 - PILL_GAP }
            : !measured && !expanded
              ? { overflow: 'hidden', maxHeight: UNMEASURED_FOLD }
              : null,
        ]}
      >
        <View style={styles.row}>
          {group.citations.map((citation) => {
            const hidden =
              foldTop !== null && Math.round(tops[citation.id]!) >= foldTop;
            return (
              <FootnotePill
                key={citation.id}
                citation={citation}
                hidden={hidden}
                onPress={() => onOpen(citation)}
                onLayout={onPillLayout(citation.id)}
              />
            );
          })}
        </View>
      </View>
      {fold !== null && (
        <FootnoteToggle
          kind={group.kind}
          hidden={fold.hidden}
          expanded={expanded}
          onPress={() => setExpanded((open) => !open)}
        />
      )}
    </View>
  );
}

/**
 * Opens and closes a folded group. Drawn at a pill's scale and filled
 * rather than ringed, so it reads as the one thing in the group to
 * press rather than one more source to read (issue #196).
 */
export function FootnoteToggle({
  kind,
  hidden,
  expanded,
  onPress,
}: {
  kind: Group['kind'];
  hidden: number;
  expanded: boolean;
  onPress: () => void;
}) {
  const colors = useColors();
  const t = useT();

  return (
    <PressableScale
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ expanded }}
      // react-native-web reads only the aria prop, not accessibilityState.
      aria-expanded={expanded}
      accessibilityLabel={toggleLabel(t, kind, expanded, hidden)}
      style={(state) => [
        styles.toggle,
        {
          // The quiet fill, lifting a rung under the pointer or thumb —
          // the same material and the same lift as a suggestion chip.
          backgroundColor:
            state.pressed || isHovered(state) ? colors.card : colors.secondary,
        },
      ]}
      testID={`footnote-toggle-${kind}`}
    >
      <Text style={[styles.toggleText, { color: colors.secondaryForeground }]}>
        {expanded ? t('answer:showLess') : t('answer:viewMore', { count: hidden })}
      </Text>
      <Feather
        name={expanded ? 'chevron-up' : 'chevron-down'}
        size={16}
        color={colors.accent}
      />
    </PressableScale>
  );
}

/**
 * What the toggle says to a screen reader, naming the group. One entry per
 * kind, never the kind's word dropped into a sentence: other languages
 * inflect the sentence around it.
 */
function toggleLabel(
  t: ReturnType<typeof useT>,
  kind: Group['kind'],
  expanded: boolean,
  count: number,
): string {
  switch (kind) {
    case 'quran':
      return expanded ? t('answer:showFewerQuran') : t('answer:viewMoreQuran', { count });
    case 'hadith':
      return expanded ? t('answer:showFewerHadith') : t('answer:viewMoreHadith', { count });
    case 'scholarly':
      return expanded
        ? t('answer:showFewerScholarly')
        : t('answer:viewMoreScholarly', { count });
    case 'other':
      return expanded ? t('answer:showFewerOther') : t('answer:viewMoreOther', { count });
  }
}

function FootnotePill({
  citation,
  hidden,
  onPress,
  onLayout,
}: {
  citation: Citation;
  hidden: boolean;
  onPress: () => void;
  onLayout: (event: LayoutChangeEvent) => void;
}) {
  const colors = useColors();
  const t = useT();
  const label = footnoteLabel(citation);

  return (
    <PressableScale
      onPress={onPress}
      onLayout={onLayout}
      focusable={!hidden}
      accessibilityElementsHidden={hidden}
      importantForAccessibility={hidden ? 'no-hide-descendants' : 'auto'}
      aria-hidden={hidden}
      accessibilityRole="button"
      accessibilityLabel={t('answer:footnotePill', {
        marker: citation.marker,
        reference: isolateText(citation.reference),
        title: isolateText(citation.sourceTitle),
      })}
      style={(state) => [
        styles.pill,
        {
          // Outlined, not filled: a hairline ring drawn on the bare
          // paper. Visibly a control, but the opposite material to the
          // reader's own messages — their words are a solid card, the
          // sources are engraved into the page. Pressing inks the ring in.
          backgroundColor: state.pressed
            ? withAlpha(colors.heroInk, 0.38)
            : isHovered(state)
              ? withAlpha(colors.heroInk, 0.16)
              : 'transparent',
          borderColor: withAlpha(colors.heroInk, 0.55),
        },
      ]}
      testID={`footnote-${citation.marker}`}
    >
      {/* Two lines at most, whatever the source carries. */}
      <Text style={styles.pillText} numberOfLines={2} ellipsizeMode="tail">
        <Text style={[styles.marker, { color: colors.accent }]}>
          {toSuperscript(citation.marker)}
        </Text>
        <Text style={[styles.reference, { color: colors.secondaryForeground }]}>
          {' '}
          {label.reference}
        </Text>
        {label.detail && (
          <Text
            style={[
              styles.detail,
              { color: withAlpha(colors.secondaryForeground, 0.6) },
            ]}
          >
            {' · '}
            {label.detail}
          </Text>
        )}
      </Text>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  group: {
    alignSelf: 'stretch',
    gap: 6,
  },
  // Set like the folio's own kind label: case and tracking say "label".
  heading: {
    fontSize: 10.5,
    fontFamily: fonts.displayMedium,
    textTransform: 'uppercase',
    letterSpacing: 1,
  },
  // Pills flow side by side and wrap; a long one takes a row to itself.
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'flex-start',
    gap: PILL_GAP,
  },
  // A comfortable thumb target that also *looks* like one: an outlined
  // pill, never under 44pt, hugging its reference so long ones wrap
  // onto a second line, and truncate past that.
  pill: {
    maxWidth: '100%',
    minHeight: PILL_MIN_HEIGHT,
    justifyContent: 'center',
    paddingVertical: 9,
    paddingHorizontal: 15,
    // Clamped by the 44 minimum to the 22 it always drew; a wrapped
    // one settles at 24 rather than turning into a lozenge.
    ...rounded(RADIUS.xl),
    borderWidth: StyleSheet.hairlineWidth,
    cursor: 'pointer',
  },
  // The footnotes belong to the answer, so they speak in the answer's
  // voice rather than the app's chrome voice.
  pillText: {
    fontSize: 13,
    lineHeight: 19.5,
  },
  marker: {
    fontFamily: fonts.proseSemiBold,
  },
  reference: {
    fontFamily: fonts.proseMedium,
  },
  detail: {
    fontFamily: fonts.proseItalic,
  },
  // A control, not a caption: a filled pill at the footnote pills' own
  // scale, so it is exactly as easy to hit as the sources above it.
  toggle: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    marginTop: 2,
    minHeight: PILL_MIN_HEIGHT,
    paddingVertical: 9,
    paddingHorizontal: 18,
    ...rounded(RADIUS.xl),
    cursor: 'pointer',
  },
  toggleText: {
    fontSize: 13,
    fontFamily: fonts.proseSemiBold,
  },
});
