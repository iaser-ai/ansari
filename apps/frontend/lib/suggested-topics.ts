import type { SuggestedTopic } from '@/lib/api/types';
import { t } from '@/lib/i18n';

/**
 * Suggested questions are a STATIC, client-side list.
 *
 * `apps/api` has no suggested-questions endpoint and will not get one for this
 * prototype, so there is nothing to fetch and nothing to hunt for. The home
 * screen flattens these topics into the chip shelf / sample lines. Edit this
 * list to change the suggestions; no server round-trip is involved.
 *
 * The words live in the `topics` catalogue (#499), so the list is built on
 * each call, in the interface's language at that moment.
 */
export function suggestedTopics(): SuggestedTopic[] {
  return [
    {
      // Leads both the desktop's three sample lines and the phone's chip
      // shelf: a core practice, a contemporary fiqh question, and an
      // open door for anyone, wherever they stand in their faith.
      topic: t('topics:toGetYouStarted'),
      questions: [t('topics:wudu'), t('topics:investingCrypto'), t('topics:faithStep')],
    },
    {
      topic: t('topics:quran'),
      questions: [t('topics:fatihah'), t('topics:memorising')],
    },
    {
      topic: t('topics:everydayLife'),
      questions: [t('topics:kindnessToParents'), t('topics:zakat')],
    },
  ];
}
