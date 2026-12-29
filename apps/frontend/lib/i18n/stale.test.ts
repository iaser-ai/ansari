import { QueryClient } from '@tanstack/react-query';
import { createInstance } from 'i18next';
import { describe, expect, it } from 'vitest';
import { refreshOnLanguageChange } from './stale';

async function setup() {
  const i18n = createInstance();
  await i18n.init({ lng: 'en', resources: { en: {}, fr: {} }, initAsync: false });
  const client = new QueryClient();
  client.setQueryData(['conversations'], []);
  client.setQueryData(['conversations', { q: 'x' }], []);
  client.setQueryData(['conversation', 'id-1'], {});
  client.setQueryData(['suggested-questions', 'en'], []);
  return { i18n, client };
}

const invalidated = (client: QueryClient) =>
  client
    .getQueryCache()
    .getAll()
    .filter((query) => query.state.isInvalidated)
    .map((query) => JSON.stringify(query.queryKey))
    .sort();

describe('refreshOnLanguageChange', () => {
  it('marks the thread list and every thread stale when the language changes, and nothing else', async () => {
    const { i18n, client } = await setup();
    const stop = refreshOnLanguageChange(i18n, client);
    expect(invalidated(client)).toEqual([]);
    await i18n.changeLanguage('fr');
    expect(invalidated(client)).toEqual(['["conversation","id-1"]', '["conversations",{"q":"x"}]', '["conversations"]']);
    stop();
  });

  it('stops listening once unsubscribed', async () => {
    const { i18n, client } = await setup();
    refreshOnLanguageChange(i18n, client)();
    await i18n.changeLanguage('fr');
    expect(invalidated(client)).toEqual([]);
  });
});
