import { useEffect, useState } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import { i18n } from '@/lib/i18n';
import { bootLanguage } from '@/lib/i18n/boot';
import { applyDocumentLanguage } from '@/lib/i18n/direction';
import { refreshOnLanguageChange } from '@/lib/i18n/stale';

/**
 * Resolves the interface language once, at start (`lib/i18n/boot.ts`), and
 * from then on refreshes what was translated when it was fetched whenever
 * the language changes. On the web it also keeps `<html lang dir>` on the
 * language in force (a no-op on native). True once the language is in force.
 */
export function useLanguageBoot(queryClient: QueryClient): boolean {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let live = true;
    void bootLanguage().then(() => {
      applyDocumentLanguage();
      if (live) setReady(true);
    });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => refreshOnLanguageChange(i18n, queryClient), [queryClient]);

  useEffect(() => {
    i18n.on('languageChanged', applyDocumentLanguage);
    return () => i18n.off('languageChanged', applyDocumentLanguage);
  }, []);

  return ready;
}
