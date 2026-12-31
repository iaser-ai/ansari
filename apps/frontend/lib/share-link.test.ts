import { describe, expect, it } from 'vitest';
import { isConversationPath, isSharePath } from '@/lib/share-link';

describe('isSharePath', () => {
  it('matches a shared thread and nothing else', () => {
    expect(isSharePath('/share/d4757c81-660b-47f1-b178-095492dc2920')).toBe(true);
    expect(isSharePath('/share')).toBe(false);
    expect(isSharePath('/sharer/x')).toBe(false);
    expect(isSharePath('/chat/d4757c81-660b-47f1-b178-095492dc2920')).toBe(false);
  });
});

describe('isConversationPath', () => {
  const ID = 'd4757c81-660b-47f1-b178-095492dc2920';

  it.each([`/share/${ID}`, `/chat/${ID}`, `/share/${ID}/`])('%s: one conversation', (path) => {
    expect(isConversationPath(path)).toBe(true);
  });

  it.each([
    '/', '/share', '/share/', '/chat', '/chat/', '/sharer/x', '/about', `/chat/${ID}/more`,
    `/x/chat/${ID}`, `//share/${ID}`, `/chat/${ID}/?q=zakat/x`,
  ])('%s: not one', (path) => {
    expect(isConversationPath(path)).toBe(false);
  });
});
