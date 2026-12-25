import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Linking, Platform } from 'react-native';

const showNotice = vi.hoisted(() => vi.fn());
vi.mock('@/lib/notice', () => ({ showNotice }));

import { openStore } from './store-link';

const webOS = Platform.OS;
const openURL = vi.spyOn(Linking, 'openURL');
beforeEach(() => {
  openURL.mockReset();
  showNotice.mockClear();
});
afterEach(() => {
  Platform.OS = webOS;
});

const LINKS = {
  ios: ['itms-apps://itunes.apple.com/app/id6743072108', 'https://apps.apple.com/app/id6743072108'],
  android: ['market://details?id=chat.ansari.app', 'https://play.google.com/store/apps/details?id=chat.ansari.app'],
} as const;

describe.each(['ios', 'android'] as const)('the store on %s', (os) => {
  const [app, page] = LINKS[os];
  beforeEach(() => {
    Platform.OS = os;
  });

  it('opens in the store app', async () => {
    openURL.mockResolvedValue(undefined);
    await openStore();
    expect(openURL.mock.calls).toEqual([[app]]);
    expect(showNotice).not.toHaveBeenCalled();
  });

  it('opens its web page where there is no store app', async () => {
    openURL.mockRejectedValueOnce(new Error('no handler')).mockResolvedValue(undefined);
    await openStore();
    expect(openURL.mock.calls).toEqual([[app], [page]]);
    expect(showNotice).not.toHaveBeenCalled();
  });

  it('says so, with the address, when neither opens', async () => {
    openURL.mockRejectedValue(new Error('no handler'));
    await openStore();
    expect(showNotice).toHaveBeenCalledWith(expect.any(String), page);
  });
});
