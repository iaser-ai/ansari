import React from 'react';
import {
  Platform,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Animated, { FadeIn, ReduceMotion } from 'react-native-reanimated';
import { useColors } from '@/hooks/useColors';
import { useEntrance } from '@/hooks/useEntrance';
import { useDesktop } from '@/hooks/useDesktop';
import { useSidebarInset } from '@/hooks/useSidebarCollapsed';
import { useScreenLandmark } from '@/hooks/useScreenLandmark';
import { fonts } from '@/constants/colors';
import { textEnd } from '@/constants/text-align';
import {
  answerLeading,
  answerSize,
  BAR_TITLE_MAX_SCALE,
  barContentTop,
  headerBarHeight,
  phoneGutter,
  READING_COLUMN,
} from '@/constants/layout';
import { DURATION, EASE_OUT } from '@/constants/motion';
import type { LegalBlock, LegalDoc, LegalInline } from '@/constants/legal';
import { withAlpha } from '@/lib/color';
import { openEmail } from '@/lib/link';
import { heading } from '@/lib/semantics';
import { GlassCircleButton } from '@/components/GlassCircleButton';
import { HeaderBar } from '@/components/HeaderBar';
import {
  AskAnsariButton,
  InlineLink,
  Para,
  Section,
} from '@/components/ReadingPage';
import { Text } from '@/components/Text';
import { useT } from '@/lib/i18n';
import { useInterfaceDirection } from '@/lib/i18n/direction';
import { backChevron } from '@/lib/i18n/flip';

// The same single settle the About page makes — see `app/about.tsx`.
const PAGE_ENTER = FadeIn.duration(DURATION.enter)
  .easing(EASE_OUT)
  .reduceMotion(ReduceMotion.System);

function Inline({ part }: { part: LegalInline }) {
  const t = useT();
  if (typeof part === 'string') return <>{part}</>;
  if (part.kind === 'link') {
    return (
      <InlineLink onPress={() => router.push(part.href)}>
        {part.text}
      </InlineLink>
    );
  }
  return (
    <InlineLink
      onPress={() => openEmail(part.address)}
      label={t('about:emailAddress', { address: part.address })}
    >
      {part.address}
    </InlineLink>
  );
}

function Spans({ parts }: { parts: LegalInline[] }) {
  return (
    <>
      {parts.map((part, i) => (
        <Inline key={i} part={part} />
      ))}
    </>
  );
}

/**
 * A bulleted list in the answer's own list setting (`AnswerProse`): a
 * fixed, right-aligned marker column, so a wrapped line begins under the
 * first word rather than under the bullet.
 */
function List({
  items,
  desktop,
  first,
}: {
  items: LegalInline[][];
  desktop: boolean;
  first: boolean;
}) {
  const colors = useColors();
  const { width } = useWindowDimensions();
  const size = answerSize(desktop, width);
  const leading = answerLeading(desktop, width);
  return (
    <View style={!first && styles.blockGap}>
      {items.map((item, i) => (
        <View key={i} style={[styles.listRow, i > 0 && styles.listRowGap]}>
          <Text
            style={[
              styles.listMarker,
              {
                fontSize: size * 0.9,
                lineHeight: leading,
                color: withAlpha(colors.foreground, 0.62),
              },
            ]}
          >
            {'•'}
          </Text>
          <View style={styles.listContent}>
            <Para desktop={desktop} first>
              <Spans parts={item} />
            </Para>
          </View>
        </View>
      ))}
    </View>
  );
}

function Blocks({
  blocks,
  desktop,
}: {
  blocks: LegalBlock[];
  desktop: boolean;
}) {
  return (
    <>
      {blocks.map((block, i) =>
        block.type === 'p' ? (
          <Para key={i} desktop={desktop} first={i === 0}>
            <Spans parts={block.parts} />
          </Para>
        ) : (
          <List key={i} items={block.items} desktop={desktop} first={i === 0} />
        ),
      )}
    </>
  );
}

/**
 * A legal document — the Terms of Service or the Privacy Policy — set as
 * a reading page (#241).
 *
 * The same page About is: the reading column beside the rail, the
 * answer's prose size, sections parted by air under the same headings,
 * and on phones the thread's back bar. It opens on the document's own
 * title rather than the brass mark — a legal page should not dress up as
 * a title page — with the effective date under it in the standfirst's
 * italic, since that is the first thing anyone checking terms looks for.
 *
 * The words come from `constants/legal.ts` exactly as written; this
 * component only sets them. Each route names its own tab in a `<Head>`,
 * where the title scan in `lib/page-metadata.test.ts` can read it.
 */
export function LegalPage({
  doc,
  barTitle,
}: {
  doc: LegalDoc;
  /** The phone bar's short name for the page. */
  barTitle: string;
}) {
  const colors = useColors();
  const pageEnter = useEntrance(PAGE_ENTER);
  const screenLandmark = useScreenLandmark();
  const t = useT();
  const direction = useInterfaceDirection();
  const desktop = useDesktop();
  const insets = useSafeAreaInsets();
  const sidebarInset = useSidebarInset();
  const { width } = useWindowDimensions();
  const barHeight = headerBarHeight(desktop, insets.top);
  const chromeTop = desktop ? 13 : insets.top + 6;

  const goBack = () =>
    router.canGoBack() ? router.back() : router.replace('/');

  return (
    <>
      <Animated.View
        style={[styles.flex, desktop && sidebarInset]}
        {...screenLandmark}
      >
        <ScrollView
          contentContainerStyle={[
            styles.page,
            desktop && styles.pageDesktop,
            {
              paddingTop: barContentTop(desktop, insets.top),
              paddingBottom: insets.bottom + (desktop ? 72 : 56),
              ...(desktop ? null : { paddingHorizontal: phoneGutter(width) }),
            },
          ]}
          scrollIndicatorInsets={{ top: desktop ? 0 : barHeight }}
        >
          <Animated.View entering={pageEnter}>
            {/* The verbatim legal text is English only, in every interface
                language, and reads left to right even in a right-to-left
                one (#499). The bar, the back control and the way back to
                Ansari follow the interface. */}
            <View
              testID="legal-body"
              {...(Platform.OS === 'web' ? { dir: 'ltr', lang: 'en' } : null)}
              style={styles.legalBody}
            >
              <View style={styles.masthead}>
                <Text
                  {...heading(1)}
                  style={[
                    desktop ? styles.titleDesktop : styles.title,
                    { color: colors.strongForeground },
                  ]}
                >
                  {doc.title}
                </Text>
                <Text
                  style={[
                    styles.effective,
                    { color: withAlpha(colors.foreground, 0.72) },
                  ]}
                >
                  Effective Date: {doc.effectiveDate}
                </Text>
              </View>

              <Blocks blocks={doc.preamble} desktop={desktop} />

              {doc.sections.map((section) => (
                <Section
                  key={section.heading}
                  title={section.heading}
                  desktop={desktop}
                >
                  <Blocks blocks={section.blocks} desktop={desktop} />
                </Section>
              ))}

              <View
                style={[styles.closingRule, { backgroundColor: colors.border }]}
              />
            </View>

            <AskAnsariButton onPress={goBack} testID="legal-back-to-ask" />
          </Animated.View>
        </ScrollView>
      </Animated.View>

      {/* Phones have no rail, so the way back is the bar — the same one
          About and the thread wear. Desktop keeps its navigation in the
          rail. */}
      {!desktop && (
        <>
          <HeaderBar height={barHeight} />
          <View
            style={[
              styles.header,
              {
                top: chromeTop,
                start: phoneGutter(width),
                end: phoneGutter(width),
              },
            ]}
            pointerEvents="box-none"
          >
            <GlassCircleButton
              onPress={goBack}
              size={38}
              testID="back-button"
              accessibilityLabel={t('back')}
            >
              <Feather
                name={backChevron(direction)}
                size={20}
                color={colors.foreground}
              />
            </GlassCircleButton>
            <Text
              style={[styles.headerTitle, { color: colors.strongForeground }]}
              numberOfLines={1}
              maxFontSizeMultiplier={BAR_TITLE_MAX_SCALE}
            >
              {barTitle}
            </Text>
          </View>
        </>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  // Native only: Yoga's layout direction. react-native-web rejects
  // `direction` in a style (a console error in development, then drops it);
  // on the web the `dir` attribute does this.
  legalBody: Platform.OS === 'web' ? {} : { direction: 'ltr' },
  flex: {
    flex: 1,
  },
  header: {
    position: 'absolute',
    zIndex: 20,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  headerTitle: {
    flex: 1,
    fontSize: 16,
    fontFamily: fonts.displayMedium,
  },
  page: {
    paddingHorizontal: 20,
  },
  pageDesktop: {
    width: '100%',
    maxWidth: READING_COLUMN,
    alignSelf: 'center',
    paddingHorizontal: 0,
  },
  // The air the folio ornament used to stand in, kept as air: the
  // first words of the document start a section's break below the date.
  masthead: {
    alignItems: 'center',
    gap: 10,
    marginBottom: 34,
  },
  title: {
    fontSize: 28,
    lineHeight: 36,
    letterSpacing: 0.2,
    fontFamily: fonts.display,
    textAlign: 'center',
  },
  titleDesktop: {
    fontSize: 32,
    lineHeight: 41,
    letterSpacing: 0.2,
    fontFamily: fonts.display,
    textAlign: 'center',
  },
  effective: {
    fontSize: 15,
    lineHeight: 23,
    fontFamily: fonts.proseItalic,
    textAlign: 'center',
  },
  blockGap: {
    marginTop: 15,
  },
  listRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
  },
  listRowGap: {
    marginTop: 7,
  },
  listMarker: {
    minWidth: 17,
    marginEnd: 9,
    textAlign: textEnd,
    fontFamily: fonts.prose,
  },
  listContent: {
    flex: 1,
  },
  closingRule: {
    width: 64,
    height: StyleSheet.hairlineWidth,
    alignSelf: 'center',
    marginTop: 36,
    marginBottom: 26,
  },
});
