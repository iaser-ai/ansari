import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setAccessTokenGetter, setUnauthorizedHandler } from '@/lib/api/auth-bridge';
import { apiFetch } from '@/lib/api/http';
import { setAuthTokenGetter, setBaseUrl } from '@/vendor/api-client-react/custom-fetch';

/** Which token a request carries (#535), through the real `customFetch`. */
const sent: (string | null)[] = [];
let held: string | null;

beforeEach(() => {
  sent.length = 0;
  setBaseUrl('https://api.test');
  setAuthTokenGetter(() => held);
  setAccessTokenGetter(() => held);
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    sent.push(new Headers(init.headers).get('authorization'));
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  });
});
afterEach(() => {
  setAuthTokenGetter(null);
  setAccessTokenGetter(null);
  setUnauthorizedHandler(null);
  setBaseUrl(null);
  vi.unstubAllGlobals();
});

describe('a session without a JWT', () => {
  it('has one minted before the request goes, once', async () => {
    held = null;
    setUnauthorizedHandler(async () => (held = 'minted'));
    await apiFetch('/api/v2/threads');
    expect(sent).toEqual(['Bearer minted']);
  });
});
