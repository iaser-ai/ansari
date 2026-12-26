import React from 'react';
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import { router } from 'expo-router';
import Head from 'expo-router/head';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Animated, { FadeIn, ReduceMotion } from 'react-native-reanimated';
import { useColors } from '@/hooks/useColors';
import { useEntrance } from '@/hooks/useEntrance';
import { useDesktop } from '@/hooks/useDesktop';
import { useSidebarInset } from '@/hooks/useSidebarCollapsed';
import { fonts } from '@/constants/colors';
import { textEnd } from '@/constants/text-align';
import {
  BAR_TITLE_MAX_SCALE,
  barContentTop,
  headerBarHeight,
  phoneGutter,
  READING_COLUMN,
} from '@/constants/layout';
import { FEEDBACK_EMAIL } from '@/constants/legal';
import { DURATION, EASE_OUT } from '@/constants/motion';
import {
  FEATURED,
  featuredMonth,
  featuredYear,
  type FeaturedItem,
} from '@/constants/featured';
import { withAlpha } from '@/lib/color';
import { openEmail, openExternalLink } from '@/lib/link';
import { isHovered } from '@/lib/web';
import { heading } from '@/lib/semantics';
import { useScreenLandmark } from '@/hooks/useScreenLandmark';
import { AnsariMarkBrass } from '@/components/AnsariMarkBrass';
import { GlassCircleButton } from '@/components/GlassCircleButton';
import { HeaderBar } from '@/components/HeaderBar';
import {
  AskAnsariButton,
  InlineLink,
  Ornament,
  Para,
  Section,
  SectionHeading,
} from '@/components/ReadingPage';
import { Text } from '@/components/Text';
import { Trans, useT } from '@/lib/i18n';
import { useInterfaceDirection } from '@/lib/i18n/direction';
import { backChevron } from '@/lib/i18n/flip';
import { pinTextDirection } from '@/lib/pin-direction';

// Written once: the text shows the host (`{{docs}}`) and the link opens it (#557).
const DOCS_HOST = 'docs.askansari.ai';
const DOCS_URL = `https://${DOCS_HOST}/`;
const PROJECT_URL = 'https://github.com/iaser-ai/ansari';

// The page settling onto the paper. One fade, once — front matter is
// read, not performed, and a section that slides in from somewhere is
// a section the reader watches instead of reads.
const PAGE_ENTER = FadeIn.duration(DURATION.enter)
  .easing(EASE_OUT)
  .reduceMotion(ReduceMotion.System);

/**
 * One entry in the appendix, set the way a bibliography is: the year
 * hangs in its own right-aligned column and everything else begins at
 * the same left edge, so the eye runs down the titles and can still
 * date any of them without hunting.
 *
 * The whole record is the target, not just the title — three lines of
 * type about one thing should not need the reader to aim at the top one.
 */
function FeaturedEntry({
  item,
  first,
  desktop,
}: {
  item: FeaturedItem;
  first: boolean;
  desktop: boolean;
}) {
  const colors = useColors();
  const t = useT();
  const month = featuredMonth(item.date);
  const titlePin = pinTextDirection(item.title);
  return (
    <Pressable
      onPress={() => openExternalLink(item.href)}
      accessibilityRole="link"
      accessibilityLabel={t('about:featuredLabel', {
        title: item.title,
        venue: item.venue,
        month,
      })}
      accessibilityHint={t('about:opensInNewTab')}
      style={(state) => [
        styles.entry,
        !first && [styles.entryRuled, { borderTopColor: colors.border }],
        { opacity: state.pressed ? 0.62 : 1 },
      ]}
    >
      {(state) => (
        <>
          <Text
            style={[
              styles.entryYear,
              {
                color: withAlpha(colors.foreground, 0.5),
                lineHeight: desktop ? 25 : 24,
              },
            ]}
          >
            {featuredYear(item.date)}
          </Text>
          <View style={styles.entryBody}>
            {/* A piece's own title, as published: it reads and aligns by
                its own script, not the interface's (#499 stage 2,
                finding 6). */}
            <Text
              {...titlePin.props}
              style={[
                desktop ? styles.entryTitleDesktop : styles.entryTitle,
                {
                  color: colors.strongForeground,
                  textDecorationLine: isHovered(state) ? 'underline' : 'none',
                  textDecorationColor: withAlpha(colors.foreground, 0.4),
                },
                titlePin.style,
              ]}
            >
              {titlePin.mark}
              {item.title}
            </Text>
            <Text
              style={[
                styles.entryVenue,
                { color: withAlpha(colors.foreground, 0.72) },
              ]}
            >
              {t('about:featuredVenueMonth', { venue: item.venue, month })}
            </Text>
            <Text
              style={[
                styles.entryDescription,
                { color: withAlpha(colors.foreground, 0.82) },
              ]}
            >
              {item.description}
            </Text>
          </View>
        </>
      )}
    </Pressable>
  );
}

/**
 * The feedback address as a link, for a paragraph's `<0>` tag: `Trans`
 * gives it the address as its children.
 */
function FeedbackLink({ children }: { children?: React.ReactNode }) {
  const t = useT();
  return (
    <InlineLink
      onPress={() => openEmail(FEEDBACK_EMAIL)}
      label={t('about:emailAddress', { address: FEEDBACK_EMAIL })}
    >
      {children}
    </InlineLink>
  );
}

/**
 * About Ansari — the front matter of the book.
 *
 * Everything a curious reader might want to know about Ansari used to
 * live either in a two-sentence notice or on a documentation site that
 * looks nothing like the app. This is that material, set as a title
 * page and a colophon: a centred masthead, a standfirst, then sections
 * parted by air rather than by boxes, and an appendix of what has been
 * written and said about the project.
 *
 * No cards, no chips, no coloured bands. The distinction between a
 * podcast, a paper and a conference talk is carried by the words that
 * name them and by the type they are set in, which is how a printed
 * bibliography has always managed it.
 */
export default function AboutScreen() {
  const pageEnter = useEntrance(PAGE_ENTER);
  const colors = useColors();
  const t = useT();
  const direction = useInterfaceDirection();
  const screenLandmark = useScreenLandmark();
  const desktop = useDesktop();
  const insets = useSafeAreaInsets();
  const sidebarInset = useSidebarInset();
  const { width } = useWindowDimensions();
  const barHeight = headerBarHeight(desktop, insets.top);
  const chromeTop = desktop ? 13 : insets.top + 6;

  const goBack = () =>
    router.canGoBack() ? router.back() : router.replace('/');

  return (
    // The paper, the rail and the account cluster stand above the
    // navigator (see `AppFrame`), which is also where the grain is
    // turned off for this route: under a full column of type the
    // texture only competes with the letters.
    <>
      {Platform.OS === 'web' && (
        <Head>
          <title>{t('about:pageTitle')}</title>
          <meta name="description" content={t('about:pageDescription')} />
        </Head>
      )}

      {/* The colophon is the page; the rail and the back bar are the
          chrome around it. See the same landmark on the other two
          screens — there is one `main` on screen at a time. */}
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
              // The same side air a thread is read at, so moving between
              // the two pages does not move the column under the reader.
              ...(desktop ? null : { paddingHorizontal: phoneGutter(width) }),
            },
          ]}
          scrollIndicatorInsets={{ top: desktop ? 0 : barHeight }}
        >
          <Animated.View entering={pageEnter}>
            {/* The title page: the mark, the name, and one line saying
                what the thing is. Centred, and the only centred type on
                the page — everything below it is read, not presented. */}
            <View style={styles.masthead}>
              <AnsariMarkBrass height={desktop ? 46 : 40} />
              <Text
                {...heading(1)}
                style={[
                  desktop ? styles.titleDesktop : styles.title,
                  { color: colors.strongForeground },
                ]}
              >
                Ansari
              </Text>
              <Text
                style={[
                  desktop ? styles.standfirstDesktop : styles.standfirst,
                  { color: withAlpha(colors.foreground, 0.78) },
                ]}
              >
                {t('about:lead')}
              </Text>
            </View>

            {/* Each paragraph is one catalogue entry; its links are the
                entry's indexed tags (`<0>…</0>`), so a translation can move
                them within its own sentence. */}
            <Section title={t('about:sectionWhat')} desktop={desktop}>
              <Para desktop={desktop} first>
                {t('about:whatIs')}
              </Para>
            </Section>

            <Section title={t('about:sectionHowAnswers')} desktop={desktop}>
              <Para desktop={desktop} first>
                {t('about:howAnswersNotChatbot')}
              </Para>
              <Para desktop={desktop}>{t('about:howAnswersNotScholar')}</Para>
            </Section>

            <Section title={t('about:sectionChecked')} desktop={desktop}>
              <Para desktop={desktop} first>
                {t('about:checkedBenchmarks')}
              </Para>
              <Para desktop={desktop}>{t('about:checkedByHand')}</Para>
              <Para desktop={desktop}>
                <Trans
                  t={t}
                  i18nKey="about:checkedCanBeWrong"
                  values={{ email: FEEDBACK_EMAIL }}
                  components={[<FeedbackLink key="email" />]}
                />
              </Para>
            </Section>

            <Section title={t('about:sectionWho')} desktop={desktop}>
              <Para desktop={desktop} first>
                <Trans
                  t={t}
                  i18nKey="about:builds"
                  components={[
                    // The backend and the frontend are one repository, linked
                    // once, on the project's name: their tags are plain words.
                    <React.Fragment key="backend" />,
                    <React.Fragment key="frontend" />,
                    <InlineLink key="project" onPress={() => openExternalLink(PROJECT_URL)} />,
                  ]}
                />
              </Para>
            </Section>

            <Section title={t('about:sectionCosts')} desktop={desktop}>
              <Para desktop={desktop} first>
                {t('about:costs')}
              </Para>
            </Section>

            <Section title={t('about:sectionTouch')} desktop={desktop}>
              <Para desktop={desktop} first>
                <Trans
                  t={t}
                  i18nKey="about:touch"
                  values={{ email: FEEDBACK_EMAIL, docs: DOCS_HOST }}
                  components={[
                    <FeedbackLink key="email" />,
                    <InlineLink key="docs" onPress={() => openExternalLink(DOCS_URL)} />,
                  ]}
                />
              </Para>
            </Section>

            <Ornament />

            <View>
              <SectionHeading desktop={desktop}>
                {t('about:recentlyFeatured')}
              </SectionHeading>
              <Text
                style={[
                  styles.appendixNote,
                  { color: withAlpha(colors.foreground, 0.72) },
                ]}
              >
                {t('about:featuredNote')}
              </Text>
              <View style={styles.entries}>
                {FEATURED.map((item, i) => (
                  <FeaturedEntry
                    key={item.href}
                    item={item}
                    first={i === 0}
                    desktop={desktop}
                  />
                ))}
              </View>
            </View>

            <View
              style={[styles.closingRule, { backgroundColor: colors.border }]}
            />

            <AskAnsariButton onPress={goBack} testID="about-back-to-ask" />
          </Animated.View>
        </ScrollView>
      </Animated.View>

      {/* Phones have no rail, so the way back is the bar — the same one
          the thread wears, in the same place, carrying the same back
          button. Desktop keeps its navigation in the rail. */}
      {!desktop && (
        <>
          <HeaderBar height={barHeight} />
          <View
            style={[
              styles.header,
              { top: chromeTop },
              // The back disc stands on the page's own gutter, so it and
              // the first line of the column below share an edge.
              !desktop && {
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
              {t('about')}
            </Text>
          </View>
        </>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  header: {
    position: 'absolute',
    zIndex: 20,
    start: 16,
    end: 16,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  headerTitle: {
    flex: 1,
    fontSize: 16,
    fontFamily: fonts.displayMedium,
  },
  // One column at the book's own measure, centred in whatever room is
  // left beside the rail. A phone gets a little more air at the edges
  // than the thread does: this is a page to read, not a conversation.
  page: {
    paddingHorizontal: 20,
  },
  pageDesktop: {
    width: '100%',
    maxWidth: READING_COLUMN,
    alignSelf: 'center',
    paddingHorizontal: 0,
  },
  masthead: {
    alignItems: 'center',
    gap: 14,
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
  // The standfirst is a caption to the title, not reading copy: the
  // reading voice's light italic rather than the display's heavier
  // one, so it sits under the name instead of competing with it, held
  // to a shorter measure than the prose below.
  standfirst: {
    maxWidth: 400,
    fontSize: 16,
    lineHeight: 25,
    fontFamily: fonts.proseItalic,
    textAlign: 'center',
  },
  standfirstDesktop: {
    maxWidth: 440,
    fontSize: 17,
    lineHeight: 27,
    fontFamily: fonts.proseItalic,
    textAlign: 'center',
  },
  appendixNote: {
    fontSize: 15,
    lineHeight: 24,
    fontFamily: fonts.proseItalic,
    marginBottom: 4,
  },
  entries: {
    marginTop: 18,
  },
  // The hanging indent: a fixed, right-aligned year column, so every
  // title starts at the same left edge and a wrapped line falls under
  // the words rather than under the date.
  entry: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingVertical: 14,
    cursor: 'pointer',
  },
  entryRuled: {
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  entryYear: {
    width: 42,
    marginEnd: 14,
    textAlign: textEnd,
    fontSize: 13.5,
    fontFamily: fonts.displayMedium,
  },
  entryBody: {
    flex: 1,
  },
  entryTitle: {
    fontSize: 16,
    lineHeight: 24,
    fontFamily: fonts.proseMedium,
  },
  entryTitleDesktop: {
    fontSize: 16.5,
    lineHeight: 25,
    fontFamily: fonts.proseMedium,
  },
  // The venue takes the reading voice's light italic, the same caption
  // voice as the standfirst, so the kind of thing an entry is reads
  // differently from the title without a label.
  entryVenue: {
    marginTop: 3,
    fontSize: 14,
    lineHeight: 21,
    fontFamily: fonts.proseItalic,
  },
  entryDescription: {
    marginTop: 5,
    fontSize: 15,
    lineHeight: 24,
    fontFamily: fonts.prose,
  },
  closingRule: {
    width: 64,
    height: StyleSheet.hairlineWidth,
    alignSelf: 'center',
    marginTop: 36,
    marginBottom: 26,
  },
});
