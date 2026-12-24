// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Platform } from 'react-native';
import type { Message } from '@/lib/api';

// Whether the answer is selectable is decided here and handed to the
// prose, so the prose is replaced by a probe that reports what it was
// given. The rest are Expo-native or animated modules that don't load
// under Node.
vi.mock('@/components/AnswerProse', () => ({
  AnswerProse: ({ selectable }: { selectable?: boolean }) => (
    <span data-testid="prose" data-selectable={String(selectable)} />
  ),
}));
vi.mock('@/components/PressableScale', async () => {
  const { Pressable } = await import('react-native');
  return { PressableScale: Pressable };
});
const share = vi.hoisted(() => ({ openShareSheet: vi.fn(), shareContent: vi.fn(async () => 'shared') }));
vi.mock('@/lib/shareSheet', () => ({ openShareSheet: share.openShareSheet }));
vi.mock('@/lib/share-content', () => ({ shareContent: share.shareContent }));
vi.mock('@/components/SafetyCard', () => ({ SafetyCard: () => null }));
vi.mock('@expo/vector-icons', () => ({ Feather: () => null }));
vi.mock('@/lib/haptics', () => ({ tapHaptic: vi.fn() }));
vi.mock('@/lib/clipboard', () => ({ copyToClipboard: vi.fn() }));
vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock('@/lib/messageActions', () => ({ openMessageActions: vi.fn() }));
vi.mock('@/components/FootnoteGroup', () => ({ FootnoteGroup: () => null }));

import { AnswerMessage } from '@/components/AnswerMessage';

const webOS = Platform.OS;

afterEach(() => {
  cleanup();
  Platform.OS = webOS;
});

const message = {
  id: 'm1',
  role: 'assistant',
  content: 'Patience is half of faith.',
  citations: [],
} as unknown as Message;

describe('AnswerMessage on web', () => {
  // react-native is aliased to react-native-web, so Platform.OS is 'web'.
  it('hands the prose selectable text from the first render', () => {
    render(<AnswerMessage message={message} onSourcesOpen={() => {}} />);
    expect(screen.getByTestId('prose').dataset.selectable).toBe('true');
  });
});

describe('AnswerMessage on a phone', () => {
  // Selection waits for the hold menu, so the long press stays free
  // for it rather than going to the platform's magnifier.
  it('starts with the prose unselectable', () => {
    Platform.OS = 'ios';
    render(<AnswerMessage message={message} onSourcesOpen={() => {}} />);
    expect(screen.getByTestId('prose').dataset.selectable).toBe('false');
  });
});

describe('the Sources heading', () => {
  // #499 stage 2, finding 3: in Arabic, Android drew the title with no
  // count when the count was a span nested inside the title's text. The
  // title, the dot and the count are three texts in one header row now.
  const cited = {
    ...message,
    citations: [1, 2, 3].map((marker) => ({
      marker,
      sourceType: 'quran',
      reference: `Qur'an 2:${marker}`,
      title: 'Al-Baqarah',
    })),
  } as unknown as Message;

  it('shows the count in a text of its own, beside the title, not inside it', () => {
    render(<AnswerMessage message={cited} onSourcesOpen={() => {}} />);
    const count = screen.getByTestId('sources-count');
    expect(count.textContent).toBe('3');
    const title = screen.getByText('Sources');
    expect(title.contains(count)).toBe(false);
    expect(title.parentElement).toBe(count.parentElement);
  });

  it('is one heading, named with its count', () => {
    render(<AnswerMessage message={cited} onSourcesOpen={() => {}} />);
    expect(screen.getByRole('heading', { name: 'Sources, 3' })).toBeTruthy();
  });
});

describe('Share (#319)', () => {
  it("in the reader's own conversation, opens the choices for it", () => {
    share.openShareSheet.mockClear();
    share.shareContent.mockClear();
    render(<AnswerMessage message={message} onSourcesOpen={() => {}} threadId="thread-1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Share answer' }));
    expect(share.openShareSheet).toHaveBeenCalledWith({
      kind: 'answer',
      text: message.content,
      threadId: 'thread-1',
    });
    expect(share.shareContent).not.toHaveBeenCalled();
  });

  it('on a shared page, passes on the words alone: the conversation is not the reader’s', () => {
    share.openShareSheet.mockClear();
    share.shareContent.mockClear();
    render(<AnswerMessage message={message} onSourcesOpen={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Share answer' }));
    expect(share.shareContent).toHaveBeenCalledWith({ text: message.content });
    expect(share.openShareSheet).not.toHaveBeenCalled();
  });
});
