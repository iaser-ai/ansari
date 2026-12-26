// @vitest-environment jsdom
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The list of the sessions that ended in this browser (#535), over the real `localStorage`. */
const digests = vi.hoisted(() => ({ available: true, asked: 0 }));
vi.mock('@/lib/auth/crypto', () => ({
  sha256Hex: async (value: string) => {
    digests.asked += 1;
    return digests.available ? { kind: 'digest', hex: hash(value) } : { kind: 'unavailable' };
  },
}));
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

type Notice = typeof import('@/lib/auth/session-notice');
const KEY = 'ansari.endedSessions';
const stored = () => JSON.parse(localStorage.getItem(KEY) ?? '[]') as { hash: string; how: string }[];

async function load(os: 'web' | 'ios' = 'web'): Promise<Notice> {
  vi.resetModules();
  vi.doMock('react-native', () => ({ Platform: { OS: os } }));
  return import('@/lib/auth/session-notice');
}

let stops: (() => void)[] = [];
beforeEach(() => {
  localStorage.clear();
  digests.available = true;
  digests.asked = 0;
});
afterEach(() => {
  for (const stop of stops) stop();
  stops = [];
  vi.restoreAllMocks();
});

describe('the list', () => {
  it('names a session by the hash of its token, and never by the token', async () => {
    const { noteEnded, howEnded } = await load();
    await noteEnded('token-x', 'out');
    expect(stored()).toEqual([{ hash: hash('token-x'), how: 'out' }]);
    expect(localStorage.getItem(KEY)).not.toContain('token-x');
    expect(await howEnded('token-x')).toBe('out');
    expect(await howEnded('token-y')).toBeNull();
  });

  it.each([
    ['dead', 'out'],
    ['out', 'dead'],
  ] as const)('found %s, then %s: logged out wins', async (first, second) => {
    const { noteEnded, howEnded } = await load();
    await noteEnded('token-x', first);
    await noteEnded('token-x', second);
    expect(stored()).toHaveLength(1);
    expect(await howEnded('token-x')).toBe('out');
  });

  it('keeps the last 20, one said again counting as new', async () => {
    const { noteEnded, howEnded } = await load();
    for (let n = 1; n <= 20; n += 1) await noteEnded(`token-${n}`, 'dead');
    await noteEnded('token-1', 'dead');
    await noteEnded('token-21', 'dead');
    expect(stored()).toHaveLength(20);
    expect(await howEnded('token-1')).toBe('dead');
    expect(await howEnded('token-2')).toBeNull();
    expect(await howEnded('token-3')).toBe('dead');
  });

  it.each(['not json', '7', 'null', '{"hash":"a"}', '[null, 7, {"hash": 1, "how": "out"}, {"hash": "a", "how": "?"}]'])(
    'an entry that is not a list of ended sessions counts as empty, and is replaced: %s',
    async (raw) => {
      localStorage.setItem(KEY, raw);
      const { noteEnded, howEnded } = await load();
      expect(await howEnded('token-x')).toBeNull();
      await noteEnded('token-x', 'out');
      expect(stored()).toEqual([{ hash: hash('token-x'), how: 'out' }]);
    },
  );

  it('no digest is worked out with nothing to compare', async () => {
    const { howEnded } = await load();
    expect(await howEnded('token-x')).toBeNull();
    expect(digests.asked).toBe(0);
  });

  it('a session that is added while the digest is worked out is seen', async () => {
    const { noteEnded, howEnded } = await load();
    await noteEnded('token-y', 'out');
    const asked = howEnded('token-x');
    localStorage.setItem(KEY, JSON.stringify([{ hash: hash('token-x'), how: 'out' }]));
    expect(await asked).toBe('out');
  });

  it('without a digest (a plain-http page) nothing is written, and nothing matches', async () => {
    digests.available = false;
    const { noteEnded, howEnded } = await load();
    await noteEnded('token-x', 'out');
    expect(localStorage.getItem(KEY)).toBeNull();
    localStorage.setItem(KEY, JSON.stringify([{ hash: hash('token-x'), how: 'out' }]));
    expect(await howEnded('token-x')).toBeNull();
  });

  it('storage that refuses is no failure of the log-out', async () => {
    const { noteEnded, howEnded } = await load();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    await expect(noteEnded('token-x', 'out')).resolves.toBeUndefined();
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('closed', 'SecurityError');
    });
    expect(await howEnded('token-x')).toBeNull();
  });
});

describe('hearing it', () => {
  const event = (key: string | null, newValue: string | null) =>
    window.dispatchEvent(new StorageEvent('storage', { key, newValue }));
  const listOf = (token: string) => JSON.stringify([{ hash: hash(token), how: 'out' }]);

  it("takes the event's own value, whatever is stored by then", async () => {
    const { onSessionsEnded } = await load();
    const heard = vi.fn();
    stops.push(onSessionsEnded(heard));
    event(KEY, listOf('token-x'));
    expect(heard).toHaveBeenCalledTimes(1);
    expect(await heard.mock.calls[0]![0]('token-x')).toBe('out');
    expect(await heard.mock.calls[0]![0]('token-y')).toBeNull();
  });

  it('leaves every other entry, an emptied one and a cleared storage alone', async () => {
    const { onSessionsEnded } = await load();
    const heard = vi.fn();
    stops.push(onSessionsEnded(heard));
    event('ansari.sessionToken', listOf('token-x'));
    event(KEY, null);
    event(null, null);
    expect(heard).not.toHaveBeenCalled();
  });

  it.each([
    ['a tab brought to the front', () => document.dispatchEvent(new Event('visibilitychange'))],
    ['a page brought back whole', () => window.dispatchEvent(new Event('pageshow'))],
  ])('reads the entry again for %s, and not for one that is put away', async (_label, front) => {
    const { onSessionsEnded } = await load();
    const heard = vi.fn();
    stops.push(onSessionsEnded(heard));
    localStorage.setItem(KEY, listOf('token-x'));
    const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    front();
    expect(heard).not.toHaveBeenCalled();
    visible.mockReturnValue('visible');
    front();
    expect(await heard.mock.calls[0]![0]('token-x')).toBe('out');
  });

  it('stops', async () => {
    const { onSessionsEnded } = await load();
    const heard = vi.fn();
    onSessionsEnded(heard)();
    event(KEY, listOf('token-x'));
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('pageshow'));
    expect(heard).not.toHaveBeenCalled();
  });
});

it('a phone writes nothing, reads nothing and hears nothing', async () => {
  localStorage.setItem(KEY, JSON.stringify([{ hash: hash('token-x'), how: 'out' }]));
  const { noteEnded, howEnded, onSessionsEnded } = await load('ios');
  await noteEnded('token-y', 'out');
  expect(stored()).toHaveLength(1);
  expect(await howEnded('token-x')).toBeNull();
  const heard = vi.fn();
  stops.push(onSessionsEnded(heard));
  window.dispatchEvent(new StorageEvent('storage', { key: KEY, newValue: localStorage.getItem(KEY) }));
  expect(heard).not.toHaveBeenCalled();
});
