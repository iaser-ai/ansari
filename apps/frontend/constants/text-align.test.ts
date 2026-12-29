import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * `textStart` / `textEnd` (#499, stage 2 re-run): the same values in both
 * directions, because each platform already resolves them against the
 * text's layout direction. The native half of that claim is React
 * Native's, so its source is pinned below: an upgrade that changes it
 * fails here rather than misplacing text on a device.
 */
const os = vi.hoisted(() => ({ value: 'ios', rtl: true }));
vi.mock('react-native', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-native')>();
  return {
    ...actual,
    I18nManager: {
      ...actual.I18nManager,
      get isRTL() {
        return os.rtl;
      },
    },
    Platform: {
      ...actual.Platform,
      get OS() {
        return os.value;
      },
      select: (spec: Record<string, unknown>) => (os.value in spec ? spec[os.value] : spec.default),
    },
  };
});

afterEach(() => {
  vi.resetModules();
});

async function load(platform: string, rtl: boolean) {
  os.value = platform;
  os.rtl = rtl;
  vi.resetModules();
  return import('./text-align');
}

describe('textStart / textEnd', () => {
  it.each([
    ['ios', false],
    ['ios', true],
    ['android', false],
    ['android', true],
  ])('%s, rtl=%s: left is the start and right the end (React Native resolves them by direction)', async (platform, rtl) => {
    const { textStart, textEnd } = await load(platform, rtl);
    expect([textStart, textEnd]).toEqual(['left', 'right']);
  });

  it('web: CSS start and end, set by the nearest dir', async () => {
    const { textStart, textEnd } = await load('web', false);
    expect([textStart, textEnd]).toEqual(['start', 'end']);
  });
});

describe('alignTo: a text at its own start', () => {
  it('an Arabic verse: the layout start in an RTL layout, the end in an LTR one (the right, both times)', async () => {
    const { alignTo, textStart, textEnd } = await load('ios', true);
    expect(alignTo('rtl', 'rtl')).toBe(textStart);
    expect(alignTo('rtl', 'ltr')).toBe(textEnd);
    expect(alignTo('ltr', 'ltr')).toBe(textStart);
    expect(alignTo('ltr', 'rtl')).toBe(textEnd);
  });
});

describe("React Native's own resolution, pinned", () => {
  const rn = dirname(createRequire(import.meta.url).resolve('react-native/package.json'));

  it('iOS: RCTResolveTextAlignment sets left at the right and right at the left in an RTL layout', () => {
    const source = readFileSync(
      join(rn, 'ReactCommon/react/renderer/textlayoutmanager/platform/ios/react/renderer/textlayoutmanager/RCTAttributedTextUtils.mm'),
      'utf8'
    ).replace(/\s+/g, ' ');
    expect(source).toContain('case TextAlignment::Right: return isRTL ? TextAlignment::Left : TextAlignment::Right;');
    expect(source).toContain('case TextAlignment::Left: return isRTL ? TextAlignment::Right : TextAlignment::Left;');
  });

  it("Android: getTextAlignment takes right as the paragraph's opposite side and left as its normal side", () => {
    const source = readFileSync(join(rn, 'ReactAndroid/src/main/java/com/facebook/react/views/text/TextLayoutManager.kt'), 'utf8').replace(
      /\s+/g,
      ' '
    );
    expect(source).toContain('val swapNormalAndOpposite = isParagraphRTL != isScriptRTL');
    expect(source).toContain(
      'else if (alignmentAttr == "right" || alignmentAttr == "end") { alignment = if (swapNormalAndOpposite) Layout.Alignment.ALIGN_NORMAL else Layout.Alignment.ALIGN_OPPOSITE }'
    );
  });
});
