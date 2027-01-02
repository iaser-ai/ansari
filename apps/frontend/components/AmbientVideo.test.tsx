// @vitest-environment jsdom
// Which component a case gets: `AmbientVideo` here is the BROWSER's, imported
// by its full name. Vitest does not resolve `.web.tsx` as Metro does, so a plain
// import of '@/components/AmbientVideo' is the PHONES' file, which is
// `NativeAmbientVideo` (loaded as Android) and `IosAmbientVideo` (as iOS) below.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { useEffect, useState } from 'react';
import { createRequire } from 'node:module';
import path from 'node:path';
import { act, cleanup, render } from '@testing-library/react';
import { Platform, StyleSheet, type ViewProps } from 'react-native';

// Render through react-native-web: reanimated's animated wrappers are
// stood in for with plain ones, and its animation builders with no-ops.
vi.mock('react-native-reanimated', async () => {
  const { View } = await import('react-native');
  // react-native-web drops the props only native reads, so the animated
  // views' own props are kept here for a test to look at.
  const RecordedView = (props: React.ComponentProps<typeof View>) => {
    animatedViews.push(props);
    return <View {...props} />;
  };
  return {
    default: { View: RecordedView },
    Easing: { bezier: () => () => 0 },
    ReduceMotion: { System: 'system' },
    cubicBezier: () => 'ease-out',
    useReducedMotion: () => reducedMotion,
    useSharedValue: (initial: number) => {
      let value = initial;
      return { get: () => value, set: (v: number) => (value = v) };
    },
    useAnimatedStyle: (fn: () => object) => fn(),
    withTiming: (v: unknown) => v,
  };
});
vi.mock('expo-image', () => ({ Image: () => null }));
vi.mock('@/hooks/useScheme', () => ({ useScheme: () => scheme }));
// The browser's clips, for the same reason. The phones' one clip is among them.
vi.mock('@/components/ambient-sources', () =>
  import('@/components/ambient-sources.web'),
);
// The real decisions, with what each was asked kept.
vi.mock('@/lib/ambientNight', async (original) => {
  const real = await original<typeof import('@/lib/ambientNight')>();
  return { ...real, ambientTreatment: vi.fn(real.ambientTreatment) };
});

/**
 * A stand-in for expo-video's player: it records every write to
 * `playbackRate` and emits `playingChange` the way the real one does, so
 * the watchdog sees the clip running and stays out of the way.
 */
class FakePlayer {
  loop = false;
  muted = false;
  playing = false;
  status = 'readyToPlay';
  duration = 11.37;
  bufferedPosition = 11.37;
  currentTime = 0;
  rateWrites: number[] = [];
  playCalls = 0;
  /** A player that never loads and never errors (iOS Low Power Mode). */
  inert = false;
  private listeners = new Set<(playing: boolean) => void>();
  private statusListeners = new Set<(status: string) => void>();

  set playbackRate(rate: number) {
    this.rateWrites.push(rate);
  }
  play() {
    this.playCalls += 1;
    // A failed or inert element accepts the call and plays nothing.
    if (this.status === 'error' || this.inert) return;
    this.setPlaying(true);
  }
  /** The element errors, wherever it had got to. */
  fail() {
    this.status = 'error';
    this.setPlaying(false);
    this.statusListeners.forEach((fn) => fn('error'));
  }
  onStatus(fn: (status: string) => void) {
    this.statusListeners.add(fn);
    return () => {
      this.statusListeners.delete(fn);
    };
  }
  pause() {
    this.setPlaying(false);
  }
  onPlaying(fn: (playing: boolean) => void) {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }
  private setPlaying(next: boolean) {
    this.playing = next;
    this.listeners.forEach((fn) => fn(next));
  }
}

/**
 * A player over a real `<video>`, as on the web: it drops the promise that the
 * element's `play()` gives. Playback never begins by itself, as on a slow
 * device, so a pause rejects that promise.
 */
class ElementPlayer extends FakePlayer {
  readonly calls: string[] = [];
  /** Promises rejected with nobody listening: the browser reports these. */
  unhandled = 0;
  readonly element = document.createElement('video');

  constructor() {
    super();
    let reject: (() => void) | null = null;
    this.element.play = () => {
      this.calls.push('play');
      super.play();
      let handled = false;
      reject = () => {
        if (!handled) this.unhandled += 1;
      };
      return {
        catch: () => {
          handled = true;
          return Promise.resolve();
        },
      } as unknown as Promise<void>;
    };
    this.element.pause = () => {
      this.calls.push('pause');
      reject?.();
      reject = null;
      super.pause();
    };
  }
  override play() {
    void this.element.play();
  }
  override pause() {
    this.element.pause();
  }
}

let player: FakePlayer;
let reducedMotion = false;
let scheme: 'light' | 'dark' = 'light';
/** The clip each player was made for, in order. */
let sources: unknown[] = [];
/** The props of every animated view rendered, in order. */
let animatedViews: ViewProps[] = [];

vi.mock('expo-video', () => ({
  useVideoPlayer: (source: unknown, setup: (p: FakePlayer) => void) => {
    const [p] = useState(() => {
      sources.push(source);
      setup(player);
      return player;
    });
    return p;
  },
  VideoView: ({ surfaceType }: { surfaceType?: string }) => (
    <div
      data-surface={surfaceType}
      ref={(host) => {
        if (host && player instanceof ElementPlayer) host.append(player.element);
      }}
    />
  ),
}));
vi.mock('expo', () => ({
  useEvent: (p: FakePlayer, name: string, initial: object) => {
    const [value, setValue] = useState(initial);
    useEffect(() => {
      if (name === 'statusChange') return p.onStatus((status) => setValue({ status }));
      if (name !== 'playingChange') return;
      return p.onPlaying((isPlaying) => setValue({ isPlaying }));
    }, [p, name]);
    return value;
  },
}));

import {
  ambientTreatment,
  DAY_STRENGTH,
  NIGHT_STRENGTH_UNGRADED,
} from '@/lib/ambientNight';

// The component `require`s its clips the way Metro wants them. Under Node
// that is a real CommonJS require, which knows neither the `@/` alias nor
// what to do with a video, so both are taught here: an asset resolves to
// its file and loads as its own path, which is all a mocked player needs.
const assetExtensions = ['.webm', '.mp4', '.jpg'];
const Module = createRequire(import.meta.url)('node:module') as {
  _resolveFilename: (request: string, ...rest: unknown[]) => string;
  _extensions: Record<string, (m: { exports: unknown }, file: string) => void>;
};
const resolveFilename = Module._resolveFilename;
Module._resolveFilename = (request, ...rest) =>
  request.startsWith('@/assets/')
    ? path.resolve(__dirname, '..', request.slice(2))
    : resolveFilename(request, ...rest);
for (const ext of assetExtensions) {
  Module._extensions[ext] = (m, file) => {
    m.exports = file;
  };
}
// The browser's component comes first, and with it everything the two share.
// The phones' is then imported twice, as Android 14 and as an iPhone see it: it
// reads the platform once, when its module loads, and the query makes the second
// import a module of its own.
const { AmbientVideo } = await import('@/components/AmbientVideo.web');
const browserOS = Platform.OS;
Platform.OS = 'android';
const version = vi.spyOn(Platform, 'Version', 'get').mockReturnValue(34);
const { AmbientVideo: NativeAmbientVideo } = await import(
  '@/components/AmbientVideo'
);
Platform.OS = 'ios';
version.mockReturnValue('27.3');
const asIos = '@/components/AmbientVideo?ios';
const { AmbientVideo: IosAmbientVideo } = (await import(
  asIos
)) as typeof import('@/components/AmbientVideo');
Platform.OS = browserOS;
version.mockRestore();

/** Page settle (jsdom has no idle callback), the video's own beat, a
 *  buffer poll, and the rewind's settle — everything before the clip is
 *  ready to be seen. */
const UNTIL_READY = 250 + 600 + 200 + 200;

// Up to ~70s of the clock pass in 10ms commits (see `advance`). That costs
// real time, in proportion to how busy the machine is: the minute-long
// pace check alone takes from a quarter of a second to three on the same
// laptop. Against the 5s default, whether these pass was a matter of load
// (#290), so the file sets the budget its own work needs.
vi.setConfig({ testTimeout: 30_000 });

/** Moves the clock in small steps, each in its own `act`: React only
 *  re-renders when an `act` ends, so a timer a re-render would register
 *  (the next stage of the arrival) must not be skipped past in one leap.
 *
 *  It stops once its test is over. A test that runs out of time is failed
 *  but not halted: its body carries on, and left alone it would go on
 *  driving the clock and the player of the tests after it, failing every
 *  one of them for nothing they did (#290). */
const STEP_MS = 10;
let testRun = 0;
const advance = async (ms: number) => {
  const run = testRun;
  for (let left = ms; left > 0; left -= STEP_MS) {
    if (run !== testRun) throw new Error('advance() outlived its test');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(Math.min(STEP_MS, left));
    });
  }
};

beforeEach(() => {
  vi.useFakeTimers();
  player = new FakePlayer();
  reducedMotion = false;
  scheme = 'light';
  animatedViews = [];
  sources = [];
  vi.mocked(ambientTreatment).mockClear();
});

/** The layer itself: the outermost view, which wears the fade. */
const layerOpacity = (container: HTMLElement) =>
  Number((container.firstElementChild as HTMLElement).style.opacity);
/** The video's own host inside the drifting wrapper (the poster is
 *  mocked to nothing, so it is the wrapper's only child). */
const videoOpacity = (container: HTMLElement) =>
  Number(
    (container.firstElementChild?.firstElementChild?.lastElementChild as HTMLElement)
      .style.opacity,
  );
afterEach(() => {
  testRun += 1;
  cleanup();
  vi.useRealTimers();
});

describe('AmbientVideo — playback pace (issue #254)', () => {
  it('sets the rate to 1.0 once and never writes it again', async () => {
    render(<AmbientVideo dismissed={false} />);
    await advance(UNTIL_READY + 60_000);

    expect(player.rateWrites).toEqual([1]);
    expect(player.playing).toBe(true);
  });

  it('starts the clip the moment it is ready, without the watchdog', async () => {
    render(<AmbientVideo dismissed={false} />);
    // Up to the frame before it is ready: warmed, rewound, and held.
    await advance(UNTIL_READY - 10);
    expect(player.playing).toBe(false);
    const before = player.playCalls;

    // The effect that owns playback must re-run when `running` flips. The
    // watchdog would also start a stopped clip, but only 250ms later — so
    // a play inside that window can only have come from the effect.
    await advance(10);
    expect(player.playCalls).toBe(before + 1);
    expect(player.playing).toBe(true);
  });

  it('leaves no timer running once the clip is playing', async () => {
    render(<AmbientVideo dismissed={false} />);
    await advance(UNTIL_READY + 1_000);

    expect(player.playing).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('pauses the clip when the layer is dismissed', async () => {
    const { rerender } = render(<AmbientVideo dismissed={false} />);
    await advance(UNTIL_READY + 1_000);
    expect(player.playing).toBe(true);

    rerender(<AmbientVideo dismissed />);
    await advance(0);
    expect(player.playing).toBe(false);
  });
});

describe('AmbientVideo — arrival (issue #254)', () => {
  it('shows nothing — not even the poster — until the clip is ready', async () => {
    const { container } = render(<AmbientVideo dismissed={false} />);
    await advance(UNTIL_READY - 10);
    expect(layerOpacity(container)).toBe(0);

    // Then the whole layer comes up in one fade, with the clip already
    // moving under it.
    await advance(10);
    expect(layerOpacity(container)).toBe(DAY_STRENGTH);
    expect(player.playing).toBe(true);
  });

  it('fades as a CSS transition, eased in and out', async () => {
    const { container } = render(<AmbientVideo dismissed={false} />);
    await advance(UNTIL_READY);
    const layer = container.firstElementChild as HTMLElement;
    expect(layer.style.transitionProperty).toBe('opacity');
    expect(layer.style.transitionDuration).toBe('1200ms');
  });

  it('brings the poster in alone when the player fails', async () => {
    player.status = 'error';
    const { container } = render(<AmbientVideo dismissed={false} />);
    // Past the buffer wait, which primes even a clip it never heard from:
    // the failure must still keep that clip from counting as ready.
    await advance(UNTIL_READY + 9_000);
    expect(layerOpacity(container)).toBe(DAY_STRENGTH);
    expect(videoOpacity(container)).toBe(0);
    expect(player.playing).toBe(false);
  });

  it('never shows a clip that failed mid-warm-up, even once the buffer wait primes it', async () => {
    player.bufferedPosition = 0;
    const { container } = render(<AmbientVideo dismissed={false} />);
    // Settle and the video's beat: the warm-up has it playing, which
    // latches readiness. Then it errors before the buffer is whole.
    await advance(250 + 600 + 100);
    expect(player.playing).toBe(true);
    await act(async () => player.fail());

    // The buffer wait gives up and primes it anyway.
    await advance(9_000);
    expect(videoOpacity(container)).toBe(0);
    expect(layerOpacity(container)).toBe(DAY_STRENGTH);
  });

  it('hides the video again, leaving the poster, when it fails after arriving', async () => {
    const { container } = render(<AmbientVideo dismissed={false} />);
    await advance(UNTIL_READY);
    expect(videoOpacity(container)).toBe(1);

    await act(async () => player.fail());
    await advance(10);
    expect(videoOpacity(container)).toBe(0);
    expect(layerOpacity(container)).toBe(DAY_STRENGTH);
  });

  it('brings the poster in by the deadline when the clip never loads', async () => {
    player.inert = true;
    player.status = 'loading';
    player.bufferedPosition = 0;
    const { container } = render(<AmbientVideo dismissed={false} />);
    // Settle and the video's own beat, then the full deadline.
    await advance(250 + 600 + 10_000 - 10);
    expect(layerOpacity(container)).toBe(0);
    await advance(10);
    expect(layerOpacity(container)).toBe(DAY_STRENGTH);
    expect(videoOpacity(container)).toBe(0);

    // A tap can still bring the clip to life, on the poster's own frame.
    player.inert = false;
    await act(async () => {
      document.dispatchEvent(new Event('pointerdown'));
    });
    await advance(10);
    expect(player.playing).toBe(true);
    expect(videoOpacity(container)).toBe(1);
  });

  it('brings the poster in alone under reduced motion, with no player', async () => {
    reducedMotion = true;
    const { container } = render(<AmbientVideo dismissed={false} />);
    await advance(250);
    expect(layerOpacity(container)).toBe(DAY_STRENGTH);
    expect(player.playCalls).toBe(0);
  });

  it('fades out on dismissal and waits for the clip again on return', async () => {
    const { container, rerender } = render(<AmbientVideo dismissed={false} />);
    await advance(UNTIL_READY + 1_000);
    rerender(<AmbientVideo dismissed />);
    await advance(0);
    expect(layerOpacity(container)).toBe(0);

    await advance(1_000);
    player = new FakePlayer();
    rerender(<AmbientVideo dismissed={false} />);
    await advance(10);
    expect(layerOpacity(container)).toBe(0);
    await advance(UNTIL_READY);
    expect(layerOpacity(container)).toBe(DAY_STRENGTH);
  });
});

describe('AmbientVideo — a play that is cut short (issue #546)', () => {
  it('is not left unhandled when the clip is rewound before playback began', async () => {
    const slow = new ElementPlayer();
    player = slow;
    const { container } = render(<AmbientVideo dismissed={false} />);
    await advance(UNTIL_READY - 10);
    // The warm-up was cut short, which rejects its promise, and the rejection
    // was handled.
    expect(slow.calls).toEqual(['play', 'pause']);
    expect(slow.unhandled).toBe(0);

    // And the clip arrives as it always did.
    expect(layerOpacity(container)).toBe(0);
    await advance(10);
    expect(slow.calls).toEqual(['play', 'pause', 'play']);
    expect(layerOpacity(container)).toBe(DAY_STRENGTH);
    expect(videoOpacity(container)).toBe(1);
  });

  it('is not left unhandled by the watchdog, a tap or a dismissal either', async () => {
    const slow = new ElementPlayer();
    player = slow;
    const { rerender } = render(<AmbientVideo dismissed={false} />);
    await advance(UNTIL_READY);

    // The system stops the clip; the watchdog starts it again.
    await act(async () => slow.pause());
    await advance(260);
    expect(slow.calls.slice(3)).toEqual(['pause', 'play']);
    // Stopped again, and a tap comes first.
    await act(async () => slow.pause());
    await act(async () => {
      document.dispatchEvent(new Event('pointerdown'));
    });
    expect(slow.calls.slice(5)).toEqual(['pause', 'play']);

    rerender(<AmbientVideo dismissed />);
    await advance(10);
    expect(slow.calls.at(-1)).toBe('pause');
    expect(slow.unhandled).toBe(0);
  });
});

describe('AmbientVideo — the shared layer is composited as a group (issue #540)', () => {
  // Rendered here by the browser's component; the guard is in `AmbientLayer`,
  // which the phones' wears too, and the fault was Android's.
  //
  // On Android a view's opacity goes to each child on its own unless the
  // view asks to be composited as a group. The clip's TextureView is
  // opaque, so at partial opacity its draw replaces the paper instead of
  // blending with it, and the light home screen came out a mid grey.
  it('composites every partly transparent view above the clip as a group', async () => {
    render(<AmbientVideo dismissed={false} />);
    await advance(UNTIL_READY + 1_000);

    const seeThrough = animatedViews.filter(({ style }) => {
      const { opacity } = StyleSheet.flatten(style) ?? {};
      return typeof opacity === 'number' && opacity > 0 && opacity < 1;
    });
    // The layer at its day strength, at least: the check must not pass by
    // finding nothing to look at.
    expect(seeThrough.length).toBeGreaterThan(0);
    for (const props of seeThrough) {
      expect(props.needsOffscreenAlphaCompositing).toBe(true);
    }
  });
});

describe('AmbientVideo — the phone apps, and where the web differs (issue #275)', () => {
  /** The video's own beat and the rewind's settle: no page to wait for and
   *  no buffer to fill. */
  const UNTIL_READY_NATIVE = 600 + 200;
  const edgeMask = () =>
    animatedViews.map(
      ({ style }) =>
        (StyleSheet.flatten(style) as { maskImage?: string }).maskImage,
    );

  it('arrives without the page settle, the warm-up or the buffer poll', async () => {
    player.bufferedPosition = 0;
    const { container } = render(<NativeAmbientVideo dismissed={false} />);
    await advance(UNTIL_READY_NATIVE - 10);
    expect(player.playCalls).toBe(0);
    expect(layerOpacity(container)).toBe(0);

    await advance(10);
    expect(player.playCalls).toBe(1);
    expect(player.rateWrites).toEqual([1]);
    expect(layerOpacity(container)).toBe(DAY_STRENGTH);
    expect(videoOpacity(container)).toBe(1);
  });

  it('asks a clip to play only once the player can', async () => {
    player.status = 'loading';
    render(<NativeAmbientVideo dismissed={false} />);
    await advance(UNTIL_READY_NATIVE + 1_000);
    expect(player.playCalls).toBe(0);

    // And a tap is nothing to it.
    await act(async () => {
      document.dispatchEvent(new Event('pointerdown'));
    });
    expect(player.playCalls).toBe(0);
  });

  it('starts the clip again when the system stops it', async () => {
    render(<NativeAmbientVideo dismissed={false} />);
    await advance(UNTIL_READY_NATIVE);
    await act(async () => player.pause());
    await advance(240);
    expect(player.playing).toBe(false);
    await advance(20);
    expect(player.playing).toBe(true);
  });

  it('brings the poster in alone when the player fails', async () => {
    player.status = 'error';
    const { container } = render(<NativeAmbientVideo dismissed={false} />);
    await advance(UNTIL_READY_NATIVE);
    expect(layerOpacity(container)).toBe(DAY_STRENGTH);
    expect(videoOpacity(container)).toBe(0);
  });

  it('decodes into the view hierarchy on Android, and names no surface on the web', async () => {
    const surface = (container: HTMLElement) =>
      container.querySelector('[data-surface]')?.getAttribute('data-surface');
    const phone = render(<NativeAmbientVideo dismissed={false} />);
    await advance(UNTIL_READY_NATIVE);
    expect(surface(phone.container)).toBe('textureView');
    phone.unmount();

    const web = render(<AmbientVideo dismissed={false} />);
    await advance(UNTIL_READY);
    expect(videoOpacity(web.container)).toBe(1);
    expect(surface(web.container)).toBeUndefined();
  });

  it('wears at night what its own Android version can draw', async () => {
    scheme = 'dark';
    const night = ambientTreatment({
      dark: true,
      clip: 'portrait',
      platform: 'android',
      apiLevel: 34,
    });
    if (night.kind !== 'night') throw new Error('Android 14 draws at night');
    expect(night.filter).toBeDefined();

    const { container } = render(<NativeAmbientVideo dismissed={false} />);
    await advance(UNTIL_READY_NATIVE);
    expect(layerOpacity(container)).toBe(night.opacity);
    expect(StyleSheet.flatten(animatedViews[0].style)).toMatchObject({
      mixBlendMode: night.blend,
      filter: night.filter,
    });
  });

  it('asks for what an iPhone can draw, and names no API level', async () => {
    scheme = 'dark';
    const { container } = render(<IosAmbientVideo dismissed={false} />);
    await advance(UNTIL_READY_NATIVE);

    expect(vi.mocked(ambientTreatment).mock.lastCall).toEqual([
      { dark: true, clip: 'portrait', platform: 'ios', apiLevel: undefined },
    ]);
    // Night without the grade, and no surface named.
    expect(layerOpacity(container)).toBe(NIGHT_STRENGTH_UNGRADED);
    const layer = StyleSheet.flatten(animatedViews[0].style);
    expect(layer?.mixBlendMode).toBe('multiply');
    expect(layer?.filter).toBeUndefined();
    expect(container.querySelector('[data-surface]')).toBeNull();
  });

  it('fades the edges into the browser bands on the web only', async () => {
    const phone = render(<NativeAmbientVideo dismissed={false} />);
    await advance(UNTIL_READY_NATIVE);
    expect(edgeMask().length).toBeGreaterThan(0);
    expect(edgeMask().filter(Boolean)).toEqual([]);
    phone.unmount();

    // A phone's width, without being set: jsdom lays nothing out and reports a
    // width of 0, which is below the desktop breakpoint.
    animatedViews = [];
    render(<AmbientVideo dismissed={false} />);
    await advance(UNTIL_READY);
    expect(edgeMask().filter(Boolean).length).toBeGreaterThan(0);
    expect(sources.at(-1)).toMatch(/ambient-shadow\.mp4$/);
  });

  it('plays the landscape clip at desktop width, with no edge fade', async () => {
    const width = vi.spyOn(document.documentElement, 'clientWidth', 'get');
    const resize = (to: number) => {
      width.mockReturnValue(to);
      window.dispatchEvent(new Event('resize'));
    };
    try {
      resize(1280);
      render(<AmbientVideo dismissed={false} />);
      await advance(UNTIL_READY);

      expect(sources).toHaveLength(1);
      expect(sources[0]).toMatch(/ambient-shadow-desktop\.mp4$/);
      expect(vi.mocked(ambientTreatment).mock.lastCall?.[0].clip).toBe(
        'landscape',
      );
      expect(edgeMask().length).toBeGreaterThan(0);
      expect(edgeMask().filter(Boolean)).toEqual([]);
    } finally {
      cleanup();
      resize(0);
      width.mockRestore();
    }
  });
});
