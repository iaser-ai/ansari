// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The home screen at the phone's text sizes (#595). The end-to-end check sees the
 * same layout only by a narrow window, since a browser reports no text scale.
 *
 * As in `LargeText.test.tsx`: jsdom lays nothing out, so this reads the boxes the
 * phone is given, and what is not the home screen's own is stood in for.
 */
type Props = Record<string, unknown> & { children?: React.ReactNode };

const phone = vi.hoisted(() => ({
  fontScale: 1,
  questions: ['How do I perform wudu correctly?'],
  scrollTo: vi.fn(),
  focus: () => {},
}));

vi.mock('react-native', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-native')>();
  const flat = (style: unknown) =>
    JSON.stringify(actual.StyleSheet.flatten((typeof style === 'function' ? style({}) : style) as object) ?? {});
  /** An element that keeps the styles and the line limit it was given. */
  const kept = (tag: 'div' | 'span') =>
    function Kept({ style, contentContainerStyle, numberOfLines, testID, children }: Props) {
      return React.createElement(
        tag,
        {
          'data-testid': testID,
          'data-style': flat(style),
          'data-content': flat(contentContainerStyle),
          'data-lines': numberOfLines,
        },
        children,
      );
    };
  return {
    ...actual,
    Platform: { ...actual.Platform, OS: 'ios' },
    I18nManager: { isRTL: false },
    useWindowDimensions: () => ({ width: 375, height: 667, scale: 2, fontScale: phone.fontScale }),
    View: kept('div'),
    Pressable: kept('div'),
    Text: kept('span'),
    ScrollView: ({ ref, ...props }: Props & { ref?: React.Ref<unknown> }) => {
      React.useImperativeHandle(ref, () => ({ scrollTo: phone.scrollTo }));
      return kept('div')(props);
    },
  };
});
vi.mock('react-native-reanimated', async () => {
  const { View } = await import('react-native');
  const entering: object = new Proxy({}, { get: () => () => entering });
  return {
    default: { View, createAnimatedComponent: (component: unknown) => component },
    Easing: { bezier: () => () => 0 },
    FadeInDown: entering,
    ReduceMotion: { System: 'system' },
    cubicBezier: () => 'ease-out',
    interpolate: () => 0,
    useAnimatedStyle: () => ({}),
    useDerivedValue: () => ({ get: () => 0 }),
    useReducedMotion: () => true,
    useSharedValue: () => ({ get: () => 0, set: () => {} }),
    withSpring: (value: number) => value,
    withTiming: (value: number) => value,
  };
});
vi.mock('react-native-keyboard-controller', () => ({ KeyboardController: { dismiss: () => {} } }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 20, bottom: 0 }) }));
vi.mock('expo-router', () => ({
  router: {},
  useFocusEffect: (effect: () => void) => {
    phone.focus = effect;
    React.useEffect(effect, [effect]);
  },
}));
vi.mock('expo-router/head', () => ({ default: () => null }));
vi.mock('@expo/vector-icons', () => ({ Feather: () => null }));
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({}) }));
vi.mock('@/lib/haptics', () => ({ tickHaptic: () => {} }));
vi.mock('@/lib/auth/context', () => ({ useAuth: () => ({}) }));
vi.mock('@/lib/api', () => ({
  getListConversationsQueryKey: () => [],
  useCreateConversation: () => ({}),
  useListSuggestedQuestions: () => ({ isLoading: false, data: [{ topic: 'A topic', questions: phone.questions }] }),
}));
vi.mock('@/hooks/useScreenLandmark', () => ({ useScreenLandmark: () => ({}) }));
vi.mock('@/hooks/useKeyboard', () => ({ useKeyboardProgress: () => ({ get: () => 0 }) }));
vi.mock('@/hooks/useSidebarCollapsed', () => ({ useSidebarEdge: () => ({}), useSidebarInset: () => ({}) }));
vi.mock('@/hooks/useSidebarDrawer', () => ({
  openSidebarDrawer: () => {},
  settleSidebarDrawer: () => {},
  useSidebarDrawer: () => false,
  useSidebarDrawerProgress: () => ({}),
}));
const passes = vi.hoisted(() => ({ children }: { children?: React.ReactNode }) => children);
vi.mock('@/components/EdgeSwipe', () => ({ EdgeSwipe: passes }));
vi.mock('@/components/KeyboardAvoidingViewCompat', () => ({ KeyboardAvoidingViewCompat: passes }));
vi.mock('@/components/PressableScale', async () => ({ PressableScale: (await import('react-native')).Pressable }));
vi.mock('@/components/GlassCircleButton', async () => ({ GlassCircleButton: (await import('react-native')).View }));
vi.mock('@/components/ChatInput', async () => {
  const { View } = await import('react-native');
  return { ChatInput: () => <View testID="chat-input" /> };
});
vi.mock('@/components/AnsariMarkSpin', () => ({ AnsariMarkSpin: () => null }));
vi.mock('@/components/AskedQuestion', () => ({ AskedQuestion: () => null }));
vi.mock('@/components/ThinkingLine', () => ({ ThinkingLine: () => null }));

import HomeScreen from '@/app/index';

/** iOS's largest ordinary size, its first accessibility size and its largest, and Android's largest. */
const ORDINARY = [1, 1.353];
const LARGE = [1.786, 2, 3.571];

const kept = (element: Element, what = 'style'): Record<string, unknown> =>
  JSON.parse(element.closest(`[data-${what}]`)!.getAttribute(`data-${what}`)!);

const draw = (fontScale: number) => {
  phone.fontScale = fontScale;
  render(<HomeScreen />);
};
const page = () => screen.getByTestId('home-scroll');
const greeting = () => screen.getByText('Welcome, seeker of knowledge');
const suggestion = () => screen.getByText(phone.questions[0]!);

beforeEach(() => {
  phone.questions = ['How do I perform wudu correctly?'];
  phone.scrollTo.mockClear();
});
afterEach(cleanup);

describe('the home screen', () => {
  it.each([...ORDINARY, ...LARGE])('scrolls all that stands over the question box at %s', (fontScale) => {
    draw(fontScale);
    expect(page().contains(greeting())).toBe(true);
    expect(page().contains(suggestion())).toBe(true);
    expect(page().contains(screen.getByTestId('chat-input'))).toBe(false);
    // The hero has its words' height, and is not squeezed into what is left.
    let hero = greeting().parentElement!;
    while (hero.parentElement !== page()) hero = hero.parentElement!;
    expect(kept(hero)).toMatchObject({ flexGrow: 1, flexShrink: 0, flexBasis: 'auto' });
    expect(kept(hero).overflow).toBeUndefined();
  });

  it.each(LARGE)('gives a suggestion every line and the page its width at %s', (fontScale) => {
    draw(fontScale);
    expect(suggestion().getAttribute('data-lines')).toBeNull();
    expect(kept(suggestion().parentElement!).maxWidth).toBe(375 - 2 * 18);
  });

  it.each(LARGE)('ends the page with the disclaimer at %s', (fontScale) => {
    draw(fontScale);
    expect(page().contains(screen.getByTestId('home-disclaimer-in-page'))).toBe(true);
    expect(screen.queryByTestId('home-disclaimer')).toBeNull();
  });

  it.each(ORDINARY)('keeps the disclaimer under the question box at %s', (fontScale) => {
    draw(fontScale);
    expect(page().contains(screen.getByTestId('home-disclaimer'))).toBe(false);
    expect(screen.queryByTestId('home-disclaimer-in-page')).toBeNull();
  });

  it.each(LARGE)('scrolls the menu button away with the page at %s', (fontScale) => {
    draw(fontScale);
    expect(page().contains(screen.getByTestId('menu-button'))).toBe(true);
  });

  it.each(ORDINARY)('keeps the shelf and the floating menu button as they were at %s', (fontScale) => {
    draw(fontScale);
    expect(suggestion().getAttribute('data-lines')).toBe('2');
    expect(kept(suggestion().parentElement!).maxWidth).toBe(260);
    expect(page().contains(screen.getByTestId('menu-button'))).toBe(false);
  });

  it('is back at its top whenever it comes into focus', () => {
    draw(3.571);
    phone.scrollTo.mockClear();
    act(() => phone.focus());
    expect(phone.scrollTo).toHaveBeenCalledWith({ y: 0, animated: false });
  });

  it('holds air over the question box for the suggestions only', () => {
    draw(1);
    expect(kept(page(), 'content').paddingBottom).toBe(12);
    cleanup();
    phone.questions = [];
    draw(1);
    expect(kept(page(), 'content').paddingBottom).toBeUndefined();
  });
});
