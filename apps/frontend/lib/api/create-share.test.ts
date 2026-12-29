import { afterEach, describe, expect, it, vi } from 'vitest';

// The default transport pulls in Expo's runtime; every test passes its own.
vi.mock('@/lib/api/http', () => ({ apiFetch: vi.fn() }));

import { CREATE_SHARE_TIMEOUT_MS, createShareLink } from '@/lib/api/create-share';

const answer = (share_url: unknown) => ({ id: 'abc', share_url, created_at: '2026-01-01T00:00:00Z' });

afterEach(() => vi.useRealTimers());

describe('createShareLink', () => {
  it('posts to the thread and returns the full link', async () => {
    const fetchImpl = vi.fn(async (_path: string, _init: RequestInit) => answer('https://web.example.test/share/abc'));
    expect(await createShareLink('t 1', fetchImpl)).toBe('https://web.example.test/share/abc');
    expect(fetchImpl.mock.calls[0]?.[0]).toBe('/api/v2/threads/t%201/share');
    expect(fetchImpl.mock.calls[0]?.[1].method).toBe('POST');
  });

  it('accepts a local address with a port', async () => {
    expect(await createShareLink('t', async () => answer('http://localhost:8081/share/abc'))).toBe(
      'http://localhost:8081/share/abc',
    );
  });

  it.each(['/share/abc', 'share/abc', 'ansarichat://share/abc', 'https://', 'https://web.example.test', '', undefined, null])(
    'refuses %j: not a link that would open',
    async (url) => {
      await expect(createShareLink('t', async () => answer(url))).rejects.toThrow();
    },
  );

  it('passes a failed request on', async () => {
    await expect(createShareLink('t', async () => Promise.reject(new Error('offline')))).rejects.toThrow('offline');
  });

  it('gives up on a request that never answers', async () => {
    vi.useFakeTimers();
    const stuck = (_path: string, init: RequestInit) =>
      new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
    const outcome = createShareLink('t', stuck).catch((error: Error) => error.message);
    await vi.advanceTimersByTimeAsync(CREATE_SHARE_TIMEOUT_MS);
    expect(await outcome).toBe('aborted');
  });
});
