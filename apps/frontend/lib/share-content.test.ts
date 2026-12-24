// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Platform, Share } from 'react-native';
import { canOpenSharePanel, shareContent } from '@/lib/share-content';

const webOS = Platform.OS;
const URL = 'https://web.example.test/share/abc';

/** The browser's panel, behind react-native-web's real `Share`. */
function browserPanel(share: unknown) {
  Object.defineProperty(navigator, 'share', { value: share, configurable: true });
}

afterEach(() => {
  Platform.OS = webOS;
  Reflect.deleteProperty(navigator, 'share');
  vi.restoreAllMocks();
});

describe('shareContent', () => {
  it.each([
    ['web', { url: URL }],
    ['ios', { url: URL }],
    // Android's panel ignores `url`.
    ['android', { message: URL }],
  ] as const)('on %s hands a link over as %j', async (os, payload) => {
    const share = vi.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction', activityType: undefined });
    Platform.OS = os;
    expect(await shareContent({ url: URL })).toBe('shared');
    expect(share).toHaveBeenCalledWith(payload);
  });

  it('hands words over as a message', async () => {
    const share = vi.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction', activityType: undefined });
    expect(await shareContent({ text: 'Sabr' })).toBe('shared');
    expect(share).toHaveBeenCalledWith({ message: 'Sabr' });
  });

  it('a browser panel put away is dismissed, not failed', async () => {
    browserPanel(vi.fn().mockRejectedValue(new DOMException('Share canceled', 'AbortError')));
    expect(await shareContent({ url: URL })).toBe('dismissed');
  });

  it('a browser panel that refuses, or is not there, has failed', async () => {
    browserPanel(vi.fn().mockRejectedValue(new DOMException('No gesture', 'NotAllowedError')));
    expect(await shareContent({ url: URL })).toBe('failed');
    browserPanel(undefined);
    expect(await shareContent({ url: URL })).toBe('failed');
  });

  it("iOS's own dismissal is dismissed", async () => {
    vi.spyOn(Share, 'share').mockResolvedValue({ action: 'dismissedAction', activityType: undefined });
    Platform.OS = 'ios';
    expect(await shareContent({ url: URL })).toBe('dismissed');
  });
});

describe('canOpenSharePanel', () => {
  it('is always true on a phone, and on the web only with navigator.share', () => {
    expect(canOpenSharePanel()).toBe(false);
    browserPanel(vi.fn());
    expect(canOpenSharePanel()).toBe(true);
    Reflect.deleteProperty(navigator, 'share');
    Platform.OS = 'android';
    expect(canOpenSharePanel()).toBe(true);
  });
});
