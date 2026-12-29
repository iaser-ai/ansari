import React, { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useColors } from '@/hooks/useColors';
import { isolateText, useT } from '@/lib/i18n';
import { fonts } from '@/constants/colors';
import { alignTo } from '@/constants/text-align';
import { useInterfaceDirection } from '@/lib/i18n/direction';
import { openExternalLink } from '@/lib/link';
import { PressableScale } from '@/components/PressableScale';
import { toSuperscript } from '@/components/CitationChip';
import { Text } from '@/components/Text';
import type { Citation } from '@/lib/api';
import { titleWithoutGrades } from '@/lib/document-citations';
import { pinTextDirection } from '@/lib/pin-direction';
import { sourceKindLabel } from '@/lib/footnote-groups';

/**
 * One source, set as a page from the book it came from — the app's
 * signature surface, the "illuminated folio".
 *
 * It used to be the whole of the citation sheet, which could only ever
 * show the one source a reader had touched. Sources belong to the
 * answer, not to a sentence, so the folio is now a card: the panel and
 * the phone sheet both stack these in marker order, and the card knows
 * nothing about which of the two is holding it.
 *
 * The order is the order of a note at the foot of a printed page: the
 * superior figure and the reference first, the work beneath it, then
 * the Arabic set in Amiri (classical Naskh) under a gold ornament rule,
 * the translation, and finally the way out to the full text.
 *
 * Everything below the reference is optional, because a source is:
 * a hadith often arrives with no Arabic, and a scholarly work with no
 * link. Each part simply does not draw, and what is left still reads as
 * a page rather than as a card with holes in it.
 */
export function SourceFolio({ citation }: { citation: Citation }) {
  const colors = useColors();
  const t = useT();
  const interfaceDirection = useInterfaceDirection();

  // Reference data is shown as served, so it reads AND aligns by its own
  // script, never the interface's (#499 stage 2, finding 6): an English
  // translation in the Arabic interface sits at the left, as on the web.
  const referencePin = pinTextDirection(citation.reference);
  const titlePin = pinTextDirection(titleWithoutGrades(citation));
  const translationPin = pinTextDirection(citation.translationText ?? '');

  return (
    <View style={styles.folio} testID={`source-folio-${citation.marker}`}>
      <View style={styles.head}>
        {/* One quiet ink for every kind. The label used to split brass
            for hadith and emerald for everything else, which asked
            colour to carry a distinction the word already states — and
            put a second hue in the folio, where the brass is meant to
            be the only one. */}
        <Text style={[styles.kind, { color: colors.mutedForeground }]}>
          {sourceKindLabel(citation.sourceType)}
        </Text>
        <Text
          {...referencePin.props}
          style={[styles.reference, { color: colors.strongForeground }, referencePin.style]}
        >
          {referencePin.mark}
          <Text style={[styles.marker, { color: colors.accent }]}>
            {toSuperscript(citation.marker)}
            {'\u2009'}
          </Text>
          {citation.reference}
        </Text>
        {/* A hadith graded several times lists every verdict below, so
            its title drops the one-line summary the pill shows. */}
        {titleWithoutGrades(citation) !== '' && (
          <Text
            {...titlePin.props}
            style={[styles.sourceTitle, { color: colors.mutedForeground }, titlePin.style]}
          >
            {titlePin.mark}
            {titleWithoutGrades(citation)}
          </Text>
        )}
        {citation.grades && (
          <View style={styles.grades} testID={`source-grades-${citation.marker}`}>
            <Text style={[styles.gradesLabel, { color: colors.mutedForeground }]}>
              {t('answer:grades')}
            </Text>
            {citation.grades.map((grade, index) => {
              const gradePin = pinTextDirection(grade);
              return (
                <Text
                  key={index}
                  {...gradePin.props}
                  style={[
                    styles.grade,
                    { color: colors.mutedForeground },
                    gradePin.style,
                  ]}
                >
                  {gradePin.mark}
                  {index + 1}.{'\u2002'}
                  {grade}
                </Text>
              );
            })}
          </View>
        )}
      </View>

      {citation.arabicText && (
        <>
          <View style={styles.ornamentRow}>
            <View
              style={[styles.ornamentRule, { backgroundColor: colors.accent }]}
            />
            <Text style={[styles.ornament, { color: colors.accent }]}>۝</Text>
            <View
              style={[styles.ornamentRule, { backgroundColor: colors.accent }]}
            />
          </View>
          {/* A passage is the one thing on this page a reader is
              likely to want the words of, and the folio has no hold
              menu of its own competing for the press, so selection is
              simply on — on a phone as well as under a cursor. */}
          <Text
            selectable
            style={[styles.arabic, { color: colors.cardForeground, textAlign: alignTo('rtl', interfaceDirection) }]}
          >
            {citation.arabicText}
          </Text>
        </>
      )}

      <Text
        selectable
        {...translationPin.props}
        style={[
          styles.translation,
          { color: colors.cardForeground },
          citation.arabicText ? styles.translationSpacing : null,
          translationPin.style,
        ]}
      >
        {translationPin.mark}
        {citation.translationText}
      </Text>

      {/* The way out to the book, set as a line of the page rather than
          as a control laid on it. It used to be a filled block in the
          app's darkest ink, which on a stack of folios made the eye
          land on four black bars before it landed on a single word of
          the sources they belong to. A reader who has come this far is
          looking for the source; the link only has to be findable, and
          a rule under a line of type is how a book says "continued
          elsewhere". */}
      {citation.url && <SourceLink citation={citation} />}
    </View>
  );
}

/**
 * The line out to the book. Quiet at rest — muted ink with a brass rule
 * under it — and it takes the page's full ink under the pointer, which
 * is all a link has ever needed to do.
 */
function SourceLink({ citation }: { citation: Citation }) {
  const colors = useColors();
  const t = useT();
  const [hovered, setHovered] = useState(false);
  const ink = hovered ? colors.strongForeground : colors.mutedForeground;

  return (
    <PressableScale
      onPress={() => void openExternalLink(citation.url!)}
      hitSlop={10}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      style={(state) => [styles.link, { opacity: state.pressed ? 0.55 : 1 }]}
      testID={`source-open-${citation.marker}`}
      accessibilityRole="link"
      accessibilityLabel={t('answer:readFullSourceFor', {
        reference: isolateText(citation.reference),
      })}
    >
      <Text
        style={[
          styles.linkText,
          { color: ink, textDecorationColor: colors.accent },
        ]}
      >
        {t('answer:readFullSource')}
      </Text>
      <Feather
        name="arrow-up-right"
        size={13}
        color={hovered ? ink : colors.accent}
      />
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  folio: {
    gap: 14,
  },
  head: {
    gap: 2,
  },
  // Every word on this page is the serif an answer is set in — the
  // folio is a leaf out of a book, and a grotesque label at the head of
  // it read as a form field. Only the case and the tracking say
  // "label".
  kind: {
    fontSize: 10.5,
    fontFamily: fonts.displayMedium,
    textTransform: 'uppercase',
    letterSpacing: 1,
  },
  reference: {
    fontSize: 19.5,
    fontFamily: fonts.display,
  },
  // The note's own number, kept in the brass the rest of the folio is
  // illuminated in, so a reader can see at a glance which mark in the
  // answer this page answers.
  marker: {
    fontFamily: fonts.displayMedium,
  },
  // The work itself, in the italic a bibliography sets a title in.
  sourceTitle: {
    fontSize: 13.5,
    lineHeight: 19,
    fontFamily: fonts.proseItalic,
  },
  // Every verdict, one to a line and packed as tight as the title above
  // them: a list to scan, not a paragraph to read.
  grades: {
    marginTop: 6,
  },
  gradesLabel: {
    fontSize: 10.5,
    fontFamily: fonts.displayMedium,
    textTransform: 'uppercase',
    letterSpacing: 1,
    marginBottom: 2,
  },
  grade: {
    fontSize: 13.5,
    lineHeight: 19,
    fontFamily: fonts.proseItalic,
  },
  ornamentRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginBottom: -4,
  },
  ornamentRule: {
    flex: 1,
    height: StyleSheet.hairlineWidth,
    opacity: 0.6,
  },
  ornament: {
    fontSize: 18,
    lineHeight: 24,
  },
  arabic: {
    fontSize: 26,
    lineHeight: 52,
    fontFamily: fonts.arabic,
    // Aligned at render by its own script (`alignTo`): the right, always.
    writingDirection: 'rtl',
  },
  // The translation reads in the answer's own voice, because that is
  // what it is: prose to be read, not a field to be scanned.
  translation: {
    fontSize: 15,
    lineHeight: 25,
    fontFamily: fonts.prose,
  },
  translationSpacing: {
    marginTop: -2,
  },
  link: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    paddingVertical: 2,
    cursor: 'pointer',
  },
  linkText: {
    fontSize: 14,
    fontFamily: fonts.proseMedium,
    textDecorationLine: 'underline',
  },
});
