import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A phone's two folders, as `expo-file-system` shows them. What each call did is
 * in `calls`, so the order can be read; `broken` names a call that throws.
 */
const phone = vi.hoisted(() => ({
  os: 'ios',
  uri: '',
  cache: new Set<string>(),
  documents: new Set<string>(),
  calls: [] as string[],
  broken: '',
  /** What a deletion leaves behind without an error. */
  stays: '',
}));

vi.mock('react-native', () => ({ Platform: { get OS() { return phone.os; } } }));
vi.mock('expo-file-system', () => {
  const call = (name: string) => {
    phone.calls.push(name);
    if (phone.broken === name) throw new Error(name);
  };
  return {
    Paths: {
      document: 'documents',
      cache: {
        get uri() { return phone.uri; },
        list: () => {
          call('list');
          return [...phone.cache].map((name) => ({
            name,
            delete: () => {
              call(`delete ${name}`);
              if (phone.stays !== name) phone.cache.delete(name);
            },
          }));
        },
      },
    },
    File: class {
      constructor(folder: string, private readonly name: string) {
        if (folder !== 'documents') throw new Error(`the marker is in ${folder}`);
      }
      get exists() {
        call('marker?');
        return phone.documents.has(this.name);
      }
      create() {
        call('mark');
        phone.documents.add(this.name);
      }
    },
  };
});

/** One launch of its own. */
async function launch(): Promise<boolean> {
  vi.resetModules();
  phone.calls = [];
  const { deleteOldAppFiles } = await import('./old-app-files');
  return deleteOldAppFiles();
}

const CACHE = { ios: 'file:///var/mobile/Containers/Data/Application/0F0C2B7E/Library/Caches/', android: 'file:///data/user/0/chat.ansari.app/cache/' };
const OLD = { ios: ['io.sentry', 'SentryCrash'], android: ['sentry'] };
/** Near misses, which belong to somebody else. */
const OTHERS = ['io.sentry.other', 'Sentry', 'sentrycrash', 'neighbour'];

beforeEach(() => {
  Object.assign(phone, { os: 'ios', uri: CACHE.ios, cache: new Set([...OLD.ios, ...OTHERS]), documents: new Set(), calls: [], broken: '', stays: '' });
});

describe("deleting the old app's files", () => {
  it.each(['ios', 'android'] as const)('%s: deletes its folders by exact name, then leaves the marker', async (os) => {
    phone.os = os;
    phone.uri = CACHE[os];
    phone.cache = new Set([...OLD[os], ...OTHERS]);
    expect(await launch()).toBe(true);
    expect([...phone.cache]).toEqual(OTHERS);
    expect(phone.documents.size).toBe(1);
    expect(phone.calls).toEqual(['marker?', 'list', ...OLD[os].map((name) => `delete ${name}`), 'list', 'mark', 'marker?']);
  });

  it.each([[[]], [['io.sentry']], [['SentryCrash']]])('a folder that is not there counts as deleted: only %j', async (there) => {
    phone.cache = new Set(there);
    expect(await launch()).toBe(true);
    expect(phone.cache.size).toBe(0);
  });

  it("does nothing on a later launch, so this app's own waiting reports stay", async () => {
    await launch();
    phone.cache.add('io.sentry');
    expect(await launch()).toBe(true);
    expect(phone.calls).toEqual(['marker?']);
    expect(phone.cache).toContain('io.sentry');
  });

  it.each(['marker?', 'list', 'delete io.sentry', 'delete SentryCrash', 'mark'])(
    'when "%s" fails, the SDK may not start, and the next launch finishes it',
    async (broken) => {
      phone.broken = broken;
      expect(await launch()).toBe(false);
      expect(phone.documents.size).toBe(0);
      phone.broken = '';
      expect(await launch()).toBe(true);
      expect([...phone.cache]).toEqual(OTHERS);
    },
  );

  it.each([
    ['ios', CACHE.android],
    ['ios', CACHE.ios.replace('Caches/', 'Caches/chat.ansari.app/')],
    ['ios', CACHE.ios.replace('Library/', '')],
    ['android', CACHE.ios],
    ['android', CACHE.android.replace('/cache/', '/code_cache/')],
    ['android', ''],
  ])('%s: another cache folder than the old app had, %s: nothing is deleted or marked, and the SDK may not start', async (os, uri) => {
    Object.assign(phone, { os, uri });
    expect(await launch()).toBe(false);
    expect(phone.calls).toEqual(['marker?']);
    phone.uri = CACHE[os as 'ios'];
    expect(await launch()).toBe(true);
  });

  it('when a folder stays without an error, the SDK may not start, and there is no marker', async () => {
    phone.stays = 'SentryCrash';
    expect(await launch()).toBe(false);
    expect(phone.documents.size).toBe(0);
  });
});
