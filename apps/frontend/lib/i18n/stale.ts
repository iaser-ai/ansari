import type { QueryClient } from '@tanstack/react-query';
import type { i18n as I18n } from 'i18next';

/**
 * What is translated when it is fetched, not when it is drawn, and so goes
 * stale when the interface language changes (#499):
 *
 *   - the thread list and each thread: an untitled thread's name
 *     (`chat:untitled`, in `lib/api/mappers.ts`), and the Qur'an reference
 *     and grade summary of a document citation (`lib/document-citations.ts`).
 *
 * Suggested questions carry the language in their query key, so they are
 * fetched afresh by themselves. Notices and errors already on screen stay
 * in the language they were raised in.
 *
 * Returns the unsubscribe.
 */
export const LANGUAGE_STALE_KEYS = [['conversations'], ['conversation']] as const;

export function refreshOnLanguageChange(i18n: I18n, queryClient: QueryClient): () => void {
  const refresh = () => {
    for (const queryKey of LANGUAGE_STALE_KEYS) {
      void queryClient.invalidateQueries({ queryKey: [...queryKey] });
    }
  };
  i18n.on('languageChanged', refresh);
  return () => i18n.off('languageChanged', refresh);
}
