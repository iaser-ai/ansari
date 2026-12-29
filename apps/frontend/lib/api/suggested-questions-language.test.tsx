// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

// The transport is not under test, and reaches Expo's native runtime.
vi.mock('@/lib/api/http', () => ({ apiFetch: vi.fn() }));
vi.mock('@/lib/api/streaming', () => ({ streamChat: vi.fn() }));
import React from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { getListSuggestedQuestionsQueryKey, useListSuggestedQuestions } from '@/lib/api/hooks';
import { i18n, registerDrafts } from '@/lib/i18n';

// The Arabic catalogue is drafts: registered as a build that shows drafts does.
registerDrafts();

/**
 * The suggested questions follow a live change of language (#499): their
 * query is keyed by the language, and a caller's own key cannot drop it
 * (the home screen once passed one, and the list stayed English).
 */
afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe('useListSuggestedQuestions', () => {
  it('rebuilds the list in the new language, even given a key without one', async () => {
    const client = new QueryClient();
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(
      () => useListSuggestedQuestions({ query: { queryKey: getListSuggestedQuestionsQueryKey() } }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.data?.[0]?.questions[0]).toBe('How do I perform wudu correctly?'));
    await act(async () => {
      await i18n.changeLanguage('ar');
    });
    await waitFor(() => expect(result.current.data?.[0]?.questions[0]).toBe('كيف أتوضأ وضوءًا صحيحًا؟'));
  });
});
