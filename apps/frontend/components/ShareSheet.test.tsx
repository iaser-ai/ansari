// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Platform } from 'react-native';

/**
 * Sharing from a conversation (#319): the hold menu and the share sheet, on
 * their real stores. `Sheet` is stood in by a box that, like the real one,
 * still draws its contents while it leaves, and whose exit the test finishes
 * by hand, because what may happen between
 * a sheet starting to leave and having left is half of what is tested.
 */
vi.mock('react-native-reanimated', () => ({
  Easing: { bezier: () => () => 0 },
  ReduceMotion: { System: 'system' },
  cubicBezier: () => 'ease-out',
}));
vi.mock('@expo/vector-icons', () => ({ Feather: () => null }));
vi.mock('@/lib/haptics', () => ({ tapHaptic: vi.fn(), doneHaptic: vi.fn(), failedHaptic: vi.fn() }));
vi.mock('@/components/PressableScale', async () => {
  const { Pressable } = await import('react-native');
  return { PressableScale: Pressable };
});
vi.mock('@/components/SourcePanel', () => ({ answerExcerpt: (text: string) => text }));
const exits = vi.hoisted(() => new Map<string, () => void>());
vi.mock('@/components/Sheet', () => ({
  Sheet: ({
    open,
    onDismissed,
    header,
    children,
    accessibilityLabel,
  }: {
    open: boolean;
    onDismissed: () => void;
    header: React.ReactNode;
    children: React.ReactNode;
    accessibilityLabel: string;
  }) => {
    const name = accessibilityLabel.startsWith('Actions') ? 'menu' : 'share';
    const [mounted, setMounted] = React.useState(open);
    if (open && !mounted) setMounted(true);
    exits.set(name, () => {
      setMounted(false);
      onDismissed();
    });
    return open || mounted ? (
      <div data-testid={open ? `${name}-sheet` : `${name}-sheet-leaving`}>
        {header}
        {children}
      </div>
    ) : null;
  },
}));
const createShareLink = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api/create-share', () => ({ createShareLink }));
const copyToClipboard = vi.hoisted(() => vi.fn());
vi.mock('@/lib/clipboard', () => ({ copyToClipboard }));
const panel = vi.hoisted(() => ({ shareContent: vi.fn(), canOpenSharePanel: vi.fn() }));
vi.mock('@/lib/share-content', () => panel);
const toast = vi.hoisted(() => Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }));
vi.mock('@/lib/toast', () => ({ toast }));
const announce = vi.hoisted(() => vi.fn());
vi.mock('@/lib/announce', () => ({ announce }));

import { MessageActionSheet } from '@/components/MessageActionSheet';
import { ShareSheet } from '@/components/ShareSheet';
import { setAnswerStreaming } from '@/lib/i18n/busy';
import { closeMessageActions, openMessageActions } from '@/lib/messageActions';
import { closeShareSheet, openShareSheet } from '@/lib/shareSheet';

const webOS = Platform.OS;
const URL = 'https://web.example.test/share/abc';
const ANSWER = { kind: 'answer', text: 'Sabr is patience.', threadId: 'thread-1' } as const;

const open = (target: Parameters<typeof openShareSheet>[0] = ANSWER) => act(() => openShareSheet(target));
const tap = (id: string) => act(async () => void fireEvent.click(screen.getByTestId(id)));
const finishExit = (name: 'menu' | 'share') => act(async () => exits.get(name)?.());
/** What the terms card does (#484): put every sheet away, whatever it is doing. */
const termsCard = () =>
  act(() => {
    closeMessageActions();
    closeShareSheet();
  });
const shown = (id: string) => screen.queryByTestId(id) !== null;

/** A link request the test settles when it likes. */
function pendingLink() {
  let resolve!: (url: string) => void;
  let reject!: (error: Error) => void;
  createShareLink.mockImplementationOnce(
    () =>
      new Promise<string>((res, rej) => {
        resolve = res;
        reject = rej;
      }),
  );
  return {
    arrive: () => act(async () => resolve(URL)),
    fail: () => act(async () => reject(new Error('offline'))),
  };
}

function expectNothingHappened() {
  expect(copyToClipboard).not.toHaveBeenCalled();
  expect(panel.shareContent).not.toHaveBeenCalled();
  expect(toast.success).not.toHaveBeenCalled();
  expect(toast.error).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.clearAllMocks();
  createShareLink.mockReset().mockResolvedValue(URL);
  copyToClipboard.mockReset().mockResolvedValue(true);
  panel.shareContent.mockReset().mockResolvedValue('shared');
  panel.canOpenSharePanel.mockReset().mockReturnValue(true);
});
afterEach(() => {
  cleanup();
  act(() => {
    closeMessageActions();
    closeShareSheet();
    setAnswerStreaming(false);
  });
  Platform.OS = webOS;
});

describe('the choices', () => {
  it("offers the answer's words and a link to the conversation, and makes no link by itself", () => {
    render(<ShareSheet threadId="thread-1" />);
    open();
    expect(screen.getByTestId('share-text').textContent).toBe('Share this answer');
    expect(screen.getByTestId('share-link').textContent).toBe('Share conversation link');
    expect(createShareLink).not.toHaveBeenCalled();
  });

  it('names a question as one', () => {
    render(<ShareSheet threadId="thread-1" />);
    open({ ...ANSWER, kind: 'question' });
    expect(screen.getByTestId('share-text').textContent).toBe('Share this question');
  });

  it('will not make a link while an answer is being written, and says why', async () => {
    render(<ShareSheet threadId="thread-1" />);
    open();
    act(() => setAnswerStreaming(true));
    expect(screen.getByTestId('share-link').textContent).toContain('once Ansari has finished answering');
    await tap('share-link');
    expect(createShareLink).not.toHaveBeenCalled();
    act(() => setAnswerStreaming(false));
    await tap('share-link');
    expect(createShareLink).toHaveBeenCalledTimes(1);
  });

  it('on the web, shares the words from the tap itself', async () => {
    render(<ShareSheet threadId="thread-1" />);
    open();
    // Synchronously: a browser would refuse the panel later.
    act(() => void fireEvent.click(screen.getByTestId('share-text')));
    expect(panel.shareContent).toHaveBeenCalledWith({ text: ANSWER.text });
    expect(shown('share-sheet')).toBe(false);
  });

  it('on a phone, shares the words once the sheet has left', async () => {
    Platform.OS = 'ios';
    render(<ShareSheet threadId="thread-1" />);
    open();
    await tap('share-text');
    expect(panel.shareContent).not.toHaveBeenCalled();
    await finishExit('share');
    expect(panel.shareContent).toHaveBeenCalledWith({ text: ANSWER.text });
  });
});

describe('the link', () => {
  it('shows the wait and who can read it, and offers nothing to pass on until it arrives', async () => {
    const link = pendingLink();
    render(<ShareSheet threadId="thread-1" />);
    open();
    await tap('share-link');
    expect(createShareLink).toHaveBeenCalledWith('thread-1');
    expect(shown('share-link-creating')).toBe(true);
    expect(screen.getByTestId('share-sheet').textContent).toContain('Anyone with this link can read');
    expect(shown('share-copy-link') || shown('share-send-link')).toBe(false);
    await link.arrive();
    expect(screen.getByTestId('share-link-url').textContent).toBe(URL);
    expect(announce).toHaveBeenLastCalledWith('The link is ready');
    expectNothingHappened();
  });

  it('two quick taps make one link', () => {
    pendingLink();
    render(<ShareSheet threadId="thread-1" />);
    open();
    const row = screen.getByTestId('share-link');
    act(() => {
      fireEvent.click(row);
      fireEvent.click(row);
    });
    expect(createShareLink).toHaveBeenCalledTimes(1);
  });

  it('copies from the tap itself, then says so once the sheet has left', async () => {
    render(<ShareSheet threadId="thread-1" />);
    open();
    await tap('share-link');
    let copied = 0;
    await act(async () => {
      fireEvent.click(screen.getByTestId('share-copy-link'));
      copied = copyToClipboard.mock.calls.length;
    });
    expect(copied).toBe(1);
    expect(copyToClipboard).toHaveBeenCalledWith(URL);
    expect(shown('share-sheet')).toBe(false);
    await finishExit('share');
    expect(toast.success).toHaveBeenCalledWith('Link copied');
  });

  it('a refused copy is said in the sheet, with the link still there to select', async () => {
    copyToClipboard.mockResolvedValue(false);
    render(<ShareSheet threadId="thread-1" />);
    open();
    await tap('share-link');
    await tap('share-copy-link');
    expect(screen.getByTestId('share-link-problem').textContent).toContain("Couldn't copy the link");
    expect(shown('share-link-url')).toBe(true);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('on the web, putting the share panel away keeps the link; sharing it closes the sheet', async () => {
    panel.shareContent.mockResolvedValueOnce('dismissed');
    render(<ShareSheet threadId="thread-1" />);
    open();
    await tap('share-link');
    await tap('share-send-link');
    expect(panel.shareContent).toHaveBeenCalledWith({ url: URL });
    expect(shown('share-link-url')).toBe(true);
    expect(shown('share-link-problem')).toBe(false);
    await tap('share-send-link');
    expect(shown('share-sheet')).toBe(false);
  });

  it('on the web, a share panel that fails is said in the sheet', async () => {
    panel.shareContent.mockResolvedValue('failed');
    render(<ShareSheet threadId="thread-1" />);
    open();
    await tap('share-link');
    await tap('share-send-link');
    expect(screen.getByTestId('share-link-problem').textContent).toContain('Copy the link instead');
  });

  it('on a phone, shares the link once the sheet has left', async () => {
    Platform.OS = 'ios';
    render(<ShareSheet threadId="thread-1" />);
    open();
    await tap('share-link');
    await tap('share-send-link');
    expect(panel.shareContent).not.toHaveBeenCalled();
    await finishExit('share');
    expect(panel.shareContent).toHaveBeenCalledWith({ url: URL });
  });

  it('a browser with no share panel is offered the link, and its copy alone', async () => {
    panel.canOpenSharePanel.mockReturnValue(false);
    render(<ShareSheet threadId="thread-1" />);
    open();
    expect(shown('share-text')).toBe(false);
    await tap('share-link');
    expect(shown('share-copy-link')).toBe(true);
    expect(shown('share-send-link')).toBe(false);
  });

  it('a failure is said, offers no link, and can be tried again', async () => {
    const link = pendingLink();
    render(<ShareSheet threadId="thread-1" />);
    open();
    await tap('share-link');
    await link.fail();
    expect(screen.getByTestId('share-link-problem').textContent).toContain("couldn't be created");
    expect(shown('share-link-url') || shown('share-copy-link') || shown('share-send-link')).toBe(false);
    await tap('share-retry');
    expect(screen.getByTestId('share-link-url').textContent).toBe(URL);
    expect(shown('share-link-problem')).toBe(false);
  });

  it('a second Share of the same answer starts from the choices, not from the last link', async () => {
    render(<ShareSheet threadId="thread-1" />);
    open();
    await tap('share-link');
    act(() => closeShareSheet());
    open(); // before the sheet has finished leaving
    expect(shown('share-link')).toBe(true);
    expect(shown('share-link-url')).toBe(false);
  });
});

describe('from the hold menu', () => {
  const hold = (threadId?: string) =>
    act(() => openMessageActions({ kind: 'question', text: 'What is sabr?', threadId, onSelectText: () => {} }));

  it('raises the share sheet once the menu has left', async () => {
    render(<><MessageActionSheet /><ShareSheet threadId="thread-1" /></>);
    hold('thread-1');
    await tap('message-action-share');
    expect(shown('menu-sheet') || shown('share-sheet')).toBe(false);
    await finishExit('menu');
    expect(screen.getByTestId('share-text').textContent).toBe('Share this question');
  });

  it('without a conversation of its own, shares the words as before', async () => {
    render(<><MessageActionSheet /><ShareSheet threadId="thread-1" /></>);
    hold();
    await tap('message-action-share');
    expect(panel.shareContent).not.toHaveBeenCalled();
    await finishExit('menu');
    expect(panel.shareContent).toHaveBeenCalledWith({ text: 'What is sabr?' });
    expect(shown('share-sheet')).toBe(false);
  });
});

describe('asked for on a screen that has gone', () => {
  const screenOf = (threadId: string | null) => (
    <><MessageActionSheet />{threadId && <ShareSheet key={threadId} threadId={threadId} />}</>
  );
  const hold = () => act(() => openMessageActions({ ...ANSWER, onSelectText: () => {} }));

  it.each(['thread-1', 'thread-2'])('left between Share and the menu\'s exit: %s, opened next, shows no sheet', async (next) => {
    const { rerender } = render(screenOf('thread-1'));
    hold();
    await tap('message-action-share');
    rerender(screenOf(null));
    await finishExit('menu');
    rerender(screenOf(next));
    expect(shown('share-sheet')).toBe(false);
  });

  it.each(['thread-1', 'thread-2'])('left while the menu is still up: %s, opened next, shows no sheet', async (next) => {
    const { rerender } = render(screenOf('thread-1'));
    hold();
    rerender(screenOf(null));
    await tap('message-action-share');
    await finishExit('menu');
    rerender(screenOf(next));
    expect(shown('share-sheet')).toBe(false);
  });

  it('another conversation took its place while the menu was up: it is not offered the first one', async () => {
    const { rerender } = render(screenOf('thread-1'));
    hold();
    rerender(screenOf('thread-2'));
    await tap('message-action-share');
    await finishExit('menu');
    expect(shown('share-sheet')).toBe(false);
  });

  it('two conversations mounted at once: only the one asked shows a sheet', () => {
    render(<><ShareSheet threadId="thread-2" /><ShareSheet threadId="thread-1" /></>);
    open();
    expect(screen.getAllByTestId('share-sheet')).toHaveLength(1);
  });
});

describe('put away by the terms card (#484)', () => {
  const both = <><MessageActionSheet /><ShareSheet threadId="thread-1" /></>;
  /** The next Share is a clean one: the choices, then a link of its own. */
  async function expectCleanStart() {
    vi.clearAllMocks();
    open();
    expect(shown('share-text') && shown('share-link')).toBe(true);
    expect(shown('share-link-url') || shown('share-link-problem') || shown('share-link-creating')).toBe(false);
    await tap('share-link');
    expect(screen.getByTestId('share-link-url').textContent).toBe(URL);
  }

  it("between the hold menu's exit and the share sheet's opening: it never opens", async () => {
    render(both);
    act(() => openMessageActions({ ...ANSWER, onSelectText: () => {} }));
    await tap('message-action-share');
    termsCard();
    await finishExit('menu');
    expect(shown('share-sheet')).toBe(false);
    expectNothingHappened();
    await expectCleanStart();
  });

  it.each(['arrive', 'fail'] as const)('while a link is being made, which then turns out to %s: silence', async (end) => {
    const link = pendingLink();
    render(both);
    open();
    await tap('share-link');
    termsCard();
    announce.mockClear();
    // Before the sheet has left, when a late result could still be drawn.
    await link[end]();
    expect(announce).not.toHaveBeenCalled();
    await finishExit('share');
    expect(shown('share-sheet')).toBe(false);
    expectNothingHappened();
    await expectCleanStart();
  });

  it('a late link does not land in the sheet opened after it', async () => {
    const late = pendingLink();
    render(both);
    open();
    await tap('share-link');
    termsCard();
    open();
    await late.arrive();
    expect(shown('share-link')).toBe(true);
    expect(shown('share-link-url')).toBe(false);
  });

  it.each(['share-text', 'share-send-link'])('on a phone, between tapping %s and the panel: nothing is shared', async (id) => {
    Platform.OS = 'ios';
    render(both);
    open();
    if (id === 'share-send-link') await tap('share-link');
    await tap(id);
    termsCard();
    await finishExit('share');
    expectNothingHappened();
    await expectCleanStart();
  });

  it('leaving the conversation drops the sheet with it', () => {
    const { unmount } = render(<ShareSheet threadId="thread-1" />);
    open();
    unmount();
    render(<ShareSheet threadId="thread-1" />);
    expect(shown('share-sheet')).toBe(false);
  });

  it('another conversation on the same screen starts with no sheet', () => {
    const { rerender } = render(<ShareSheet key="thread-1" threadId="thread-1" />);
    open();
    expect(shown('share-sheet')).toBe(true);
    rerender(<ShareSheet key="thread-2" threadId="thread-2" />);
    expect(shown('share-sheet')).toBe(false);
  });
});
