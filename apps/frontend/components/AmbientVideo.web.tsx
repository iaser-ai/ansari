import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { ViewInstance, ViewStyle } from 'react-native';
import type { VideoPlayer } from 'expo-video';
import { useDesktop } from '@/hooks/useDesktop';
import { AMBIENT } from '@/constants/motion';
import {
  AmbientLayer,
  BUFFER_WAIT_MAX_MS,
  ClipView,
  useClipArrival,
  useClipPlayer,
  useKeepPlaying,
  type ClipPlayerProps,
} from '@/components/AmbientLayer';
import { desktopClip, portraitClip } from '@/components/ambient-sources';

// The ambient layer in a browser. The phone apps' version is
// `AmbientVideo.tsx`.

// Two encodings of the same clip, because no single one plays
// everywhere. H.264 MP4 is the universal choice — every phone decodes
// it in hardware, and it is the only thing native AVPlayer/ExoPlayer is
// handed. WebM/VP9 exists for the one case H.264 cannot serve: a
// Chromium built without proprietary codecs (dev previews, some Linux
// browsers) cannot demux H.264 at all.
//
// Which of the two a browser is handed is decided by `webPrefersMp4`
// below, and the order it asks in is the whole of the reasoning — see
// the note there before changing it. The clips themselves live in
// `ambient-sources`, split by platform so a native build never bundles
// a WebM (#273).

/**
 * Which of the two web encodings this browser can actually play.
 *
 * H.264 is asked first, and wins wherever the answer is a confident
 * yes. That is the opposite of the obvious order — WebM is the smaller
 * file and the one this app would rather send — and the reason is that
 * `canPlayType` cannot express the question that actually matters.
 *
 * A browser is asked about `codecs="vp9"` and answers for VP9 in
 * general; the portrait clip was once VP9 *Profile 1*, 4:4:4 chroma,
 * which Apple's decoders do not implement at all. (Both WebMs are
 * Profile 0 now — see `scripts/retime-ambient.sh` — but the next encode
 * could as easily drift, and nothing here would notice.) Safari on iOS
 * learned to say yes to WebM, so from that release onwards a phone was
 * handed a file it had just claimed it could play and then could not
 * decode —
 * and what a reader saw was the poster underneath, a palm shadow that
 * never moved. There is no profile string precise enough to have caught
 * that, and there would be no way to know when the next one is wrong.
 *
 * So the order is by certainty rather than by size. H.264 Main is
 * hardware-decoded on every phone this app will ever be opened on,
 * which also makes it the cheaper clip to run even where it is the
 * larger one to fetch. WebM is left to the case it exists for: a
 * Chromium built without proprietary codecs, which cannot play H.264 at
 * all and decodes any VP9 profile in software quite happily.
 *
 * Read once: the answer cannot change while the page is open.
 */
const webPrefersMp4 = (() => {
  if (typeof document === 'undefined') return false;
  const probe = document.createElement('video');
  // Main profile, level 4.0 — the portrait clip's own encoding, not a
  // baseline stand-in for it.
  if (probe.canPlayType('video/mp4; codecs="avc1.4D4028"') === 'probably') {
    return true;
  }
  // Only a confident yes to VP9 earns the WebM; anything less, including
  // a hedge, falls back to H.264 and lets the element decide.
  return probe.canPlayType('video/webm; codecs="vp9"') !== 'probably';
})();

/**
 * Skip the video entirely for readers who asked to save data or are on a
 * connection where even ~50 KB is unwelcome. Native apps ship the clip in
 * the bundle, so there is nothing to save there.
 */
function connectionAllowsVideo(): boolean {
  const nav = globalThis.navigator as
    | (Navigator & {
        connection?: { saveData?: boolean; effectiveType?: string };
      })
    | undefined;
  const connection = nav?.connection;
  if (!connection) return true;
  if (connection.saveData) return false;
  const type = connection.effectiveType ?? '';
  return type !== 'slow-2g' && type !== '2g';
}

/**
 * Whether the page is done with everything that actually matters.
 *
 * The shadow is the least important thing on the screen and the most
 * expensive: two encodings, a still, a decoder and a compositing layer,
 * none of which any reader is waiting for. Started on a timer, as this
 * was, it lands in the middle of the first screen's own work — fonts
 * still blocking the first word, the bundle still evaluating — and
 * costs the page real time to deliver something nobody asked for. What
 * a reader sees for that is a sequence of layers assembling.
 *
 * So it waits for the load event, then for the page's fonts, then for an
 * idle moment, and the first screen gets the machine to itself. On a
 * page that never goes idle the timeout brings it in anyway.
 *
 * Native has no such notion and no bundle to fetch over the wire: there
 * the app is already up by the time the layer mounts, and the video's own
 * short delay is the only wait.
 */
/** The idle moment, on a browser that cannot report one. */
const SETTLE_FALLBACK_MS = 250;

function usePageSettled(): boolean {
  const [settled, setSettled] = useState(false);

  useEffect(() => {
    if (settled) return;

    let cancelled = false;
    let idle: number | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const idleWindow = window as unknown as {
      requestIdleCallback?: (
        cb: () => void,
        options?: { timeout: number },
      ) => number;
      cancelIdleCallback?: (handle: number) => void;
    };

    const settle = async () => {
      // A font that lands mid-fade reflows the words over the shadow while
      // it is surfacing. `fonts.ready` resolves at once if none is pending.
      await document.fonts?.ready.catch(() => undefined);
      if (cancelled) return;
      if (idleWindow.requestIdleCallback) {
        idle = idleWindow.requestIdleCallback(
          () => {
            if (!cancelled) setSettled(true);
          },
          { timeout: AMBIENT.settleIdle },
        );
      } else {
        // Safari does not ship `requestIdleCallback`, so on an iPhone this
        // is the path every reader takes. One frame past load proved too
        // soon there: the shadow arrived while the first screen was still
        // painting, and the fade dropped frames with it (issue #254). A
        // short beat lets the page's own first work finish.
        timer = setTimeout(() => {
          if (!cancelled) setSettled(true);
        }, SETTLE_FALLBACK_MS);
      }
    };

    if (document.readyState === 'complete') settle();
    else window.addEventListener('load', settle, { once: true });

    return () => {
      cancelled = true;
      window.removeEventListener('load', settle);
      if (idle !== undefined) idleWindow.cancelIdleCallback?.(idle);
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [settled]);

  return settled;
}

// ---------------------------------------------------------------------------
// The layer's own top and bottom edges, dissolved.
//
// A phone browser keeps a band of its own furniture above and below the
// page — the status bar, the address bar — and the page cannot paint
// into them. What it can decide is what meets them. The shadow used to
// run to the page's edge and stop dead against those bands, which is
// what made the app read as a strip cut out and laid over the browser
// rather than a page continuing under it: a wall of fronds, then a
// straight line, then cream.
//
// So the layer fades to nothing before it gets there, and what the
// browser's band meets is the page's own quiet stone. The grain is
// untouched — it is painted below this layer, and this reduces the
// layer's alpha rather than covering it over.
//
// Depths: the top clears the status bar and the floating menu button
// under it; the bottom clears the composer and the line beneath it. Web
// and phone only — a native app owns the whole glass and has no band to
// meet, and the desktop window is not clipped by anything.
// ---------------------------------------------------------------------------
const EDGE_FADE_TOP = 108;
const EDGE_FADE_BOTTOM = 140;
const edgeFade = {
  maskImage: `linear-gradient(to bottom, transparent 0px, #000 ${EDGE_FADE_TOP}px, #000 calc(100% - ${EDGE_FADE_BOTTOM}px), transparent 100%)`,
} as unknown as ViewStyle;

export function AmbientVideo({ dismissed }: { dismissed: boolean }) {
  const desktop = useDesktop();
  const settled = usePageSettled();

  // Desktop width drifts the landscape twin; everything else keeps the
  // portrait clip. The poster stands in for whichever will mount.
  const clip = desktop ? desktopClip : portraitClip;

  return (
    <AmbientLayer
      dismissed={dismissed}
      poster={clip.poster}
      source={webPrefersMp4 || clip.webm === undefined ? clip.mp4 : clip.webm}
      clipKind={desktop ? 'landscape' : 'portrait'}
      platform="web"
      settled={settled}
      allowsVideo={connectionAllowsVideo}
      edgeStyle={desktop ? null : edgeFade}
      Player={WebClipPlayer}
    />
  );
}

/** How close the buffer must come to the end of the clip, in seconds, to
 *  count as holding the whole of it. A buffered range rarely lands
 *  exactly on the duration the metadata claims. */
const BUFFER_EPSILON_S = 0.1;
const BUFFER_POLL_MS = 200;

/**
 * Whether the browser holds the entire clip, not merely enough of it to
 * begin.
 *
 * `canplay` — which is what "playing" on the web amounts to — promises
 * only that playback can *start*, so the first pass runs against a file
 * that is still arriving and steps wherever the buffer runs dry. Every
 * pass after it is smooth, which is exactly what the defect looked like:
 * a bad first loop and a fine clip thereafter.
 *
 * So the player is run from the moment it mounts (on the web a browser
 * fetches nothing until asked to play, so this is also what *causes* the
 * download) and the layer above simply stays invisible over its poster
 * until the buffer is whole. What happens at that point — a stop, a
 * rewind, and only then the fade — is `useClipArrival`.
 *
 * Native needs none of this: `readyToPlay` there already means playable
 * through, and no buffered range is surfaced to check.
 */
function useClipBuffered(
  player: VideoPlayer,
  hostRef: React.RefObject<ViewInstance | null>,
): boolean {
  const [buffered, setBuffered] = useState(false);

  useEffect(() => {
    if (buffered) return;

    const startedAt = Date.now();
    // Polled rather than driven by the player's `timeUpdate`, which would
    // have to be left running at an interval forever to deliver the same
    // reading. This loop stops the moment it has its answer.
    const poll = setInterval(() => {
      // A nudge, and best effort only: expo-video sets no `preload`, and
      // a phone browser left to itself fetches the minimum that lets it
      // start and dribbles in the rest. Nothing below depends on this
      // landing — it only shortens the wait.
      const host = hostRef.current as unknown as HTMLElement | null;
      const el = host?.querySelector?.('video') as HTMLVideoElement | null;
      if (el && el.preload !== 'auto') el.preload = 'auto';

      // The decision itself is the player's own reading, so it does not
      // rest on expo-video's DOM staying as it is. `bufferedPosition` is
      // the end of the buffered range holding the playhead; the warm-up
      // never seeks and the file arrives in order, so reaching the
      // duration means the whole clip is held.
      const { bufferedPosition, duration } = player;
      if (
        Number.isFinite(duration) &&
        duration > 0 &&
        bufferedPosition >= duration - BUFFER_EPSILON_S
      ) {
        clearInterval(poll);
        setBuffered(true);
        return;
      }

      if (Date.now() - startedAt >= BUFFER_WAIT_MAX_MS) {
        clearInterval(poll);
        setBuffered(true);
      }
    }, BUFFER_POLL_MS);

    return () => clearInterval(poll);
  }, [buffered, hostRef, player]);

  return buffered;
}

/**
 * Plays the clip, and settles the promise a browser gives for it.
 *
 * On the web `play()` on the element returns a promise, which is rejected
 * when a pause comes before playback has begun (`AbortError`: the rewind
 * onto the poster's frame, or the layer going away, on a slow device) and
 * when autoplay is refused (`NotAllowedError`). Neither is a failure here:
 * the watchdog, the tap and the arrival deadline deal with both, and
 * a clip that cannot be decoded is heard through the player's status. But
 * `player.play()` drops that promise, so each one reached the page as an
 * unhandled rejection and was reported as a crash (#546).
 *
 * So the element is asked directly, which is all `player.play()` does on
 * the web. Without an element (a change in expo-video's DOM) the player is
 * asked: that brings #546 back, and `scripts/check-sentry-web.mjs`, run by
 * hand, is what would show it.
 */
function playClip(
  player: VideoPlayer,
  hostRef: React.RefObject<ViewInstance | null>,
): void {
  const host = hostRef.current as unknown as HTMLElement | null;
  const el = host?.querySelector?.('video') as HTMLVideoElement | null;
  if (el) el.play()?.catch(() => undefined);
  else player.play();
}

/**
 * Mounted only once the screen is interactive and the reader hasn't
 * opted out. Unmounting releases the player via useVideoPlayer's own
 * cleanup, which stops decode work the moment the layer is dismissed.
 *
 * It never shows itself: it says when it is ready to be seen — or that
 * it never will be — and the layer above runs the one fade.
 */
function WebClipPlayer({ source, onSettle }: ClipPlayerProps) {
  const { player, foreground, isPlaying, ready, failed } =
    useClipPlayer(source);

  // On the web, playing is what *makes* a clip ready — not the other way
  // round. A browser fetches no frames until something asks it to play,
  // and iOS will not call a clip ready before it holds those frames, so
  // waiting for readiness before starting it is a deadlock: the element
  // sits on its metadata, the layer stays invisible, and the poster is
  // left standing in as a shadow that never moves. Chromium hides this
  // completely by buffering ahead unasked and reporting ready with no
  // prompting, which is why the preview has always looked right. So
  // playback starts on anything that is not an outright error and lets the
  // clip prove itself by running; the layer's fade is still held back
  // until it does, so nothing appears before there is a picture.
  const live = !failed;

  const hostRef = useRef<ViewInstance>(null);
  const play = useCallback(() => playClip(player, hostRef), [player]);
  const clipBuffered = useClipBuffered(player, hostRef);

  // Warm-up. On the web a browser fetches nothing until something asks it
  // to play, so the clip is run purely to pull itself in — invisibly, and
  // before playback proper owns it. However it looks while it does that
  // is nobody's business: the layer is at zero.
  useEffect(() => {
    if (!foreground || clipBuffered) return;
    try {
      play();
    } catch {
      // Released player — nothing to warm.
    }
  }, [play, foreground, clipBuffered]);

  const running = useClipArrival({
    player,
    clipBuffered,
    ready,
    failed,
    onSettle,
  });

  // What the watchdog and the resume handler should be enforcing at
  // any given moment: the clip is meant to be running during the warm-up
  // and once it is ready to be seen, and is deliberately stopped in
  // between while it waits on its first frame.
  const wantPlaying = running || !clipBuffered;

  useKeepPlaying({
    player,
    play,
    isPlaying,
    live,
    foreground,
    running,
    wantPlaying,
  });

  // Web autoplay policies reject play() until a user gesture; retry on
  // the first touch so the drift still comes alive in strict contexts.
  // Kept armed while the clip has never managed to play at all: after
  // the buffer wait gives up on such a clip nothing else is still
  // trying, and a tap is the one thing that can still start it.
  const awaitingGesture = !ready && !failed;
  useEffect(() => {
    if (!(wantPlaying || awaitingGesture)) return;
    const resume = () => {
      try {
        if (!player.playing) play();
      } catch {
        // Ignore — released players just stay quiet.
      }
    };
    document.addEventListener('pointerdown', resume, { passive: true });
    return () => document.removeEventListener('pointerdown', resume);
  }, [player, play, wantPlaying, awaitingGesture]);

  return (
    <ClipView
      hostRef={hostRef}
      player={player}
      running={running}
      platform="web"
    />
  );
}
