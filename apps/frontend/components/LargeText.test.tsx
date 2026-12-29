// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { StyleSheet } from 'react-native';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The drawer and an answer's source marks at the phone's text sizes (#589).
 *
 * jsdom lays nothing out, so this reads the boxes the phone is given: none may
 * be a fixed height that the text outgrows, and at a large size the past
 * questions and the foot under them must share one scroll.
 *
 * It has a harness of its own because the other component tests render through
 * react-native-web, which has no text scale, and turns a style into class names:
 * here the platform and the scale are chosen, and a style is read as given. The
 * rail also needs its data, session and routes stood in for.
 */
type Props = Record<string, unknown> & { children?: React.ReactNode };

const phone = vi.hoisted(() => ({ os: 'ios', fontScale: 1, lists: [] as Record<string, unknown>[], questions: ['A past question'], loading: false, open: undefined as string | undefined, swipe: {} as Record<string, (open: boolean) => void>, scrollToOffset: vi.fn(), type: (_text: string) => {} }));

vi.mock('react-native', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-native')>();
  /** As in the real list, a row is drawn again only when what it is given changes. */
  const Row = React.memo(function Row({ item, renderItem }: { item: unknown; renderItem: (row: { item: unknown }) => React.ReactNode; extraData: unknown }) {
    return renderItem({ item });
  });
  /** An element that keeps the style it was given, for `box` to read. */
  const kept = (tag: 'div' | 'span', kind?: string) =>
    function Kept({ style, children, testID }: Props) {
      return React.createElement(
        tag,
        {
          'data-testid': testID ?? kind,
          'data-style': JSON.stringify(
            actual.StyleSheet.flatten((typeof style === 'function' ? style({}) : style) as object) ?? {},
          ),
        },
        children,
      );
    };
  return {
    ...actual,
    Platform: { ...actual.Platform, get OS() { return phone.os; } },
    I18nManager: { isRTL: false },
    useWindowDimensions: () => ({ width: 390, height: 844, scale: 3, fontScale: phone.fontScale }),
    View: kept('div'),
    Pressable: kept('div'),
    ScrollView: kept('div', 'scroll'),
    Text: kept('span'),
    TextInput: ({ onChangeText, ...props }: Props) => {
      phone.type = onChangeText as (text: string) => void;
      return kept('span', 'field')(props);
    },
    // The drawer gives the header as an element, and no empty state or footer; the
    // real list takes those too, and component types, which this one does not draw.
    FlatList: ({ ref, ...props }: Props & { ref?: React.Ref<unknown> }) => {
      React.useImperativeHandle(ref, () => ({ scrollToOffset: phone.scrollToOffset }));
      phone.lists.push(props);
      const renderItem = props.renderItem as (row: { item: unknown }) => React.ReactNode;
      const data = props.data as unknown[];
      const keyOf = props.keyExtractor as (item: unknown) => string;
      return (
        <div data-testid="list">
          {props.ListHeaderComponent as React.ReactNode}
          {data.map((item) => (
            <Row key={keyOf(item)} item={item} renderItem={renderItem} extraData={props.extraData} />
          ))}
        </div>
      );
    },
  };
});
vi.mock('react-native-reanimated', async () => {
  const { ScrollView, Text, View } = await import('react-native');
  return {
    default: { View, Text, ScrollView, createAnimatedComponent: (component: unknown) => component },
    Easing: { bezier: () => () => 0 },
    ReduceMotion: { System: 'system' },
    cubicBezier: () => 'ease-out',
    interpolate: () => 0,
    useAnimatedStyle: () => ({}),
    useReducedMotion: () => true,
    useSharedValue: () => ({ get: () => 0, set: () => {} }),
    withTiming: (value: number) => value,
  };
});
vi.mock('@expo/vector-icons', () => ({ Feather: () => null }));
vi.mock('expo-router', () => ({ router: {}, useGlobalSearchParams: () => ({ id: phone.open }) }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 47, bottom: 34 }) }));
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({}) }));
vi.mock('@/lib/haptics', () => ({ tapHaptic: () => {} }));
vi.mock('@/lib/notice', () => ({ confirmDestructive: () => {} }));
vi.mock('@/lib/authSheet', () => ({ openAuthSheet: () => {} }));
vi.mock('@/lib/languageSheet', () => ({ openLanguageSheet: () => {} }));
vi.mock('@/lib/i18n/languages', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/i18n/languages')>()),
  languageRowShown: () => true,
}));
vi.mock('@/lib/auth/context', () => ({
  useAuth: () => ({ status: 'signedIn', session: {}, isGuest: false, resuming: false }),
}));
/** One object for each question, as a loaded list holds them, so that a row's item does not change by itself. */
const conversations = new Map<string, unknown>();
const conversation = (title: string) => {
  if (!conversations.has(title)) conversations.set(title, { id: title, title, preview: '', updatedAt: '' });
  return conversations.get(title);
};
vi.mock('@/lib/api', () => ({
  getGetConversationQueryKey: () => [],
  getListConversationsQueryKey: () => [],
  useDeleteConversation: () => ({}),
  useGetConversation: () => ({}),
  useListConversations: () => ({
    isLoading: phone.loading,
    data: phone.loading ? undefined : phone.questions.map(conversation),
  }),
}));
vi.mock('@/hooks/useSidebarCollapsed', () => ({
  useSidebarCollapsed: () => false,
  useSidebarPhase: () => ({}),
  useSidebarProgress: () => ({ get: () => 0 }),
}));
vi.mock('@/components/Placeholder', () => ({ Placeholder: () => <div data-testid="held-rows" />, PlaceholderLine: () => null }));
vi.mock('@/components/AnsariMarkBrass', () => ({ AnsariMarkBrass: () => null }));
vi.mock('@/components/SwipeToReveal', () => ({
  SwipeToReveal: ({ children, open, onOpenChange, action }: Props) => {
    const { accessibilityLabel } = action as { accessibilityLabel: string };
    phone.swipe[accessibilityLabel.includes('Another') ? 'other' : 'first'] = onOpenChange as (open: boolean) => void;
    return <div data-testid="swipe" data-open={String(open)}>{children}</div>;
  },
}));

import { AnswerProse } from '@/components/AnswerProse';
import { Sidebar } from '@/components/Sidebar';
import type { Citation } from '@/lib/api';

/** The largest text size iOS offers, as a scale. */
const LARGEST = 3.571;
/** What a flexible box needs inside a scroll, where there is no height left over to take. */
const OWN_HEIGHT = { flexGrow: 0, flexBasis: 'auto' };

const box = (element: Element): Record<string, unknown> =>
  JSON.parse(element.closest('[data-style]')!.getAttribute('data-style')!);

beforeEach(() => {
  Object.assign(phone, { os: 'ios', fontScale: 1, lists: [], questions: ['A past question'], loading: false, open: undefined, swipe: {} });
  phone.scrollToOffset.mockClear();
});
afterEach(cleanup);

describe('the drawer', () => {
  const draw = (fontScale: number) => {
    phone.fontScale = fontScale;
    render(<Sidebar drawer />);
  };
  const list = () => screen.queryByTestId('list');
  const foot = () => screen.getByTestId('sidebar-logout-button');

  it('fixes the height of no row that holds a label', () => {
    draw(LARGEST);
    const ask = screen.getByTestId('new-chat-button');
    const title = screen.getByText('A past question');
    // The row above the title's own box.
    const rows = [ask, title.parentElement!.parentElement!];
    for (const row of rows) {
      expect(box(row).height).toBeUndefined();
      expect(box(row).minHeight).toBe(ask === row ? 38 : 44);
    }
    // The field is in its slot, not laid over what follows it.
    for (let at = screen.getByTestId('field').parentElement; at && at !== ask.parentElement; at = at.parentElement) {
      expect(box(at).height).toBeUndefined();
      expect(box(at).position).not.toBe('absolute');
    }
  });

  it('scrolls the past questions and the foot as one at a large size', () => {
    draw(LARGEST);
    expect(list()!.contains(screen.getByText('Questions'))).toBe(true);
    expect(list()!.contains(foot())).toBe(true);
    expect(list()!.contains(screen.getByTestId('about-button'))).toBe(true);
  });

  // A list told not to scroll, or put inside another scroll, draws every row at once (#607).
  it.each([1, LARGEST])('leaves the scrolling to the list, so it draws only the rows near the screen, at %s', (fontScale) => {
    draw(fontScale);
    expect(screen.queryByTestId('scroll')).toBeNull();
    expect(phone.lists.at(-1)!.scrollEnabled).not.toBe(false);
    expect(StyleSheet.flatten(phone.lists.at(-1)!.style as object)).toMatchObject({ flex: 1 });
  });

  describe('a row already drawn', () => {
    const swiped = () => screen.getAllByTestId('swipe').map((row) => row.getAttribute('data-open'));
    const wash = (title: string) => box(screen.getByText(title).parentElement!.parentElement!).backgroundColor;
    beforeEach(() => {
      phone.questions = ['A past question', 'Another one'];
    });

    it('closes when another is swiped open', () => {
      draw(LARGEST);
      act(() => phone.swipe.first(true));
      expect(swiped()).toEqual(['true', 'false']);
      act(() => phone.swipe.other(true));
      expect(swiped()).toEqual(['false', 'true']);
    });

    it('is lit when its conversation is opened', () => {
      phone.fontScale = LARGEST;
      const { rerender } = render(<Sidebar drawer />);
      const unlit = wash('Another one');
      expect(wash('A past question')).toBe(unlit);
      phone.open = 'Another one';
      rerender(<Sidebar drawer />);
      expect(wash('Another one')).not.toBe(unlit);
      expect(wash('A past question')).toBe(unlit);
    });
  });

  it('keeps the same list, and so its place, when the text size crosses into the one scroll and back', () => {
    const { rerender } = render(<Sidebar drawer />);
    const before = list();
    for (const fontScale of [LARGEST, 1]) {
      phone.fontScale = fontScale;
      rerender(<Sidebar drawer />);
      expect(list()).toBe(before);
    }
  });

  // A list's footer comes after the last row DRAWN, so in a quick scroll it was seen between the questions.
  it('gives the foot as the last item, never as the footer', () => {
    phone.questions = ['A past question', 'Another one'];
    draw(LARGEST);
    const { data, keyExtractor, ...rest } = phone.lists.at(-1)! as { data: unknown[]; keyExtractor: (item: unknown) => string };
    expect(data.map(keyExtractor)).toEqual(['A past question', 'Another one', 'foot']);
    expect(rest).not.toHaveProperty('ListFooterComponent');
  });

  it('keeps the foot in that scroll while the past questions load', () => {
    phone.loading = true;
    draw(LARGEST);
    expect(list()!.contains(foot())).toBe(true);
    expect(list()!.contains(screen.getByTestId('held-rows'))).toBe(true);
    expect(screen.queryByText('A past question')).toBeNull();
    expect(screen.queryByText('Your questions will collect here.')).toBeNull();
  });

  it('gives the words for an empty list their own height in that scroll', () => {
    phone.questions = [];
    draw(LARGEST);
    expect(list()!.contains(foot())).toBe(true);
    expect(box(screen.getByText('Your questions will collect here.').parentElement!)).toMatchObject(OWN_HEIGHT);
  });

  it("leaves a tall line of Arabic or Urdu its room in the ask row's least height at the default size", () => {
    draw(1);
    const ask = box(screen.getByTestId('new-chat-button')) as { minHeight: number; paddingVertical: number };
    expect(ask.minHeight - 2 * ask.paddingVertical).toBeGreaterThanOrEqual(31);
  });

  it('brings what a search finds to the top of that scroll', () => {
    draw(LARGEST);
    act(() => phone.type('nothing like it'));
    expect(screen.getByText('Nothing matches that yet.')).toBeTruthy();
    expect(phone.scrollToOffset).toHaveBeenCalledWith({ offset: 0, animated: false });
  });

  it("lets the language's own name go under the word when the two are wider than the row", () => {
    draw(LARGEST);
    expect(box(screen.getByTestId('sidebar-language')).flexWrap).toBe('wrap');
  });

  // 1.353 is iOS's largest ordinary size, 1.786 its first accessibility one.
  it.each([1, 1.353])('keeps the foot pinned under a list of its own at %s', (fontScale) => {
    draw(fontScale);
    expect(list()!.contains(screen.getByText('A past question'))).toBe(true);
    expect(list()!.contains(foot())).toBe(false);
  });

  it('starts scrolling as one at the first accessibility size', () => {
    draw(1.786);
    expect(list()!.contains(foot())).toBe(true);
  });
});

describe("an answer's source marks", () => {
  const citation = {
    id: 'q',
    marker: 1,
    sourceType: 'quran',
    reference: "Qur'an 23:1",
    sourceTitle: "Surah al-Mu'minun",
  } as Citation;
  const draw = (content: string) =>
    render(<AnswerProse content={content} byMarker={new Map([[1, citation]])} onCitationPress={() => {}} />);

  it.each([1, 1.786, LARGEST])("holds the disc's figure, whose line is 18 points, at %s", (fontScale) => {
    phone.fontScale = fontScale;
    draw('Prose that cites. [1]');
    const figure = screen.getByText('1');
    expect(box(figure).lineHeight).toBe(18);
    const disc = box(figure.parentElement!);
    expect(disc.height).toBeCloseTo(18 * fontScale);
    expect(disc.minWidth).toBeCloseTo(18 * fontScale);
  });

  it('keeps the size of the disc and the pill at a text size below the default', () => {
    phone.fontScale = 0.823;
    draw('Prose that cites. [1]\n\n> قَدْ أَفْلَحَ ٱلْمُؤْمِنُونَ\n> Successful indeed are the believers. [1]');
    expect(box(screen.getAllByText('1')[0].parentElement!)).toMatchObject({ height: 18, minWidth: 18, borderRadius: 9 });
    expect(box(screen.getByTestId('scripture-source-1')).height).toBe(30);
  });

  it("lets the figure's own line set the disc's height on Android, which scales large type by less", () => {
    Object.assign(phone, { os: 'android', fontScale: 2 });
    draw('Prose that cites. [1]');
    const disc = box(screen.getByText('1').parentElement!);
    expect(disc.height).toBeUndefined();
    expect(disc.minHeight).toBe(18);
  });

  it.each([1, LARGEST])("holds the verse box's pill, and keeps the box's edge through its middle, at %s", (fontScale) => {
    phone.fontScale = fontScale;
    draw('قَدْ أَفْلَحَ ٱلْمُؤْمِنُونَ\nSuccessful indeed are the believers. [1]');
    const pill = screen.getByTestId('scripture-source-1');
    const height = 18 * fontScale + 12;
    expect(box(pill).height).toBeCloseTo(height);
    expect(box(pill.parentElement!).bottom).toBeCloseTo(-height / 2);
    expect(box(screen.getByTestId('answer-scripture')).paddingBottom).toBeCloseTo(18 + height / 2);
  });
});
