import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setAccessTokenGetter, setUnauthorizedHandler } from '@/lib/api/auth-bridge';
import { apiFetch } from '@/lib/api/http';
import { holderOf } from '@/lib/auth/jwt-sub';
import { customFetch, setAuthTokenGetter, setBaseUrl } from '@/vendor/api-client-react/custom-fetch';

/** A token of an account; `turn` tells one refresh's from the next. */
const jwtOf = (account: string, turn = 0) => `h.${btoa(JSON.stringify({ sub: account, turn }))}.s`;

/** Which token a request carries (#535), through the real `customFetch`. */
const sent: (string | null)[] = [];
let held: string | null;
/** What each request is answered, in order; 200 once there are none left. */
let statuses: number[] = [];

beforeEach(() => {
  sent.length = 0;
  statuses = [];
  setBaseUrl('https://api.test');
  setAuthTokenGetter(() => held);
  setAccessTokenGetter(() => held);
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    sent.push(new Headers(init.headers).get('authorization'));
    return new Response('{}', { status: statuses.shift() ?? 200, headers: { 'content-type': 'application/json' } });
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
    const mint = vi.fn(async () => (held = 'minted'));
    setUnauthorizedHandler(mint);
    await apiFetch('/api/v2/threads');
    expect(sent).toEqual(['Bearer minted']);
    expect(mint).toHaveBeenCalledTimes(1);
  });
});

describe('a request made for somebody', () => {
  const askFor = (token: string | null) =>
    apiFetch('/api/v2/threads', { method: 'POST', body: '{}', holder: holderOf(token) });

  it.each([
    ['another account', jwtOf('bilal'), jwtOf('amina')],
    ['another token, neither of them readable', 'opaque-b', 'opaque-a'],
    ['one that cannot be read', 'opaque', jwtOf('amina')],
    ['an account, when it was made for one that cannot be read', jwtOf('amina'), 'opaque'],
    ['nobody', null, jwtOf('amina')],
    ['an account, when it was made for nobody', jwtOf('amina'), null],
    ['nobody, when it was made for nobody', null, null],
  ])('held is %s: not sent', async (_label, now, meant) => {
    held = now;
    await expect(askFor(meant)).rejects.toMatchObject({ name: 'AnotherHolderError' });
    expect(sent).toEqual([]);
  });

  it.each([
    ['the identical token, though it cannot be read', 'opaque', 'opaque'],
    ['a newer token of the same account', jwtOf('amina', 1), jwtOf('amina')],
  ])('held is %s: sent, with the one held', async (_label, now, meant) => {
    held = now;
    await askFor(meant);
    expect(sent).toEqual([`Bearer ${now}`]);
  });

  it('a session whose JWT was lost: the one minted for it is compared', async () => {
    held = null;
    setUnauthorizedHandler(async () => (held = jwtOf('amina', 1)));
    await askFor(jwtOf('amina'));
    await expect(askFor(jwtOf('bilal'))).rejects.toMatchObject({ name: 'AnotherHolderError' });
    expect(sent).toEqual([`Bearer ${jwtOf('amina', 1)}`]);
  });
});

describe('the token is the one held when the request was made', () => {
  it('somebody else is held right after the call: the first is carried', async () => {
    held = jwtOf('amina');
    const request = apiFetch('/api/v2/threads');
    held = jwtOf('bilal');
    await request;
    expect(sent).toEqual([`Bearer ${jwtOf('amina')}`]);
  });

  it('nobody was signed in: none is carried, though somebody signs in before it is sent', async () => {
    held = null;
    setUnauthorizedHandler(async () => null);
    const request = apiFetch('/api/v2/threads');
    held = jwtOf('bilal');
    await request;
    expect(sent).toEqual([null]);
  });
});

describe('the retry after a 401', () => {
  beforeEach(() => {
    held = jwtOf('amina');
    statuses = [401];
  });

  it('carries the token it has checked, though a newer one of the account is held by then', async () => {
    setUnauthorizedHandler(async () => {
      held = jwtOf('amina', 2);
      return jwtOf('amina', 1);
    });
    await apiFetch('/api/v2/threads', { holder: holderOf(held) });
    expect(sent).toEqual([`Bearer ${jwtOf('amina')}`, `Bearer ${jwtOf('amina', 1)}`]);
  });

  it('after a log-out nobody is held: not sent again', async () => {
    setUnauthorizedHandler(async () => {
      held = null;
      return jwtOf('amina', 1);
    });
    await expect(apiFetch('/api/v2/threads')).rejects.toMatchObject({ status: 401 });
    expect(sent).toEqual([`Bearer ${jwtOf('amina')}`]);
  });
});

describe("customFetch's token", () => {
  const PATH = '/api/v2/threads';
  beforeEach(() => void (held = 'held'));

  it.each([
    ['given: in place of the one held', PATH, { token: 'given' }, 'Bearer given'],
    ['given as null: none', PATH, { token: null }, null],
    ['not given: the one held, as before', PATH, {}, 'Bearer held'],
    ['given undefined: the one held', PATH, { token: undefined }, 'Bearer held'],
    ['an absolute address gets none, given', 'https://elsewhere.test/x', { token: 'given' }, null],
    ['an absolute address gets none, held', 'https://elsewhere.test/x', {}, null],
    ['a header of its own stands', PATH, { token: 'given', headers: { authorization: 'Basic x' } }, 'Basic x'],
  ])('%s', async (_label, url, options, bearer) => {
    await customFetch(url, options);
    expect(sent).toEqual([bearer]);
  });
});
