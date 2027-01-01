import React, { useEffect, useState } from 'react';
import {
  AppState,
  StyleSheet,
  type ViewInstance,
  type ViewStyle,
} from 'react-native';
import { Image } from 'expo-image';
import { useVideoPlayer, VideoView, type VideoPlayer } from 'expo-video';
import { useEvent } from 'expo';
import Animated, { useReducedMotion } from 'react-native-reanimated';
import { useScheme } from '@/hooks/useScheme';
import { AMBIENT, EASE_IN_OUT_CSS, EASE_OUT_CSS } from '@/constants/motion';
import {
  ambientTreatment,
  videoSurfaceType,
  type Clip,
  type Platform,
} from '@/lib/ambientNight';

// What the native and the web ambient layer share: the fade, the drift,
// the day and night treatment, and a player's life from mount to loop.
// `AmbientVideo.tsx` (native) and `AmbientVideo.web.tsx` each supply the
// clip and a player built from the hooks below. Nothing here asks which
// platform it is on.

// ---------------------------------------------------------------------------
// The pace.
//
// The clip plays at exactly 1.0x and nothing ever changes its rate. The
// speed the shadow crosses the wall at is baked into the file instead.
//
// That is the cure for a judder that only a phone showed (issue #254).
// The layer used to play a 30 fps file at 8/11 speed, which put ~21.8
// source frames a second in front of a 60 Hz display: a number that does
// not divide the refresh, so frames were held for an irregular mix of two
// and three refreshes and the drift surged and hesitated several times a
// second. Measured in mobile Safari with `requestVideoFrameCallback`:
// 233 frames held for three refreshes and 21 for two at 8/11, against 352
// of 354 held for exactly two at 1.0x. A desktop hides the difference; a
// phone does not.
//
// So the slowness lives in the file. The clips are retimed by 11/8 with
// motion interpolation (`scripts/retime-ambient.sh`, which holds the
// procedure), so plain playback moves the shadow exactly as fast as the
// old 8/11 did, with every presented frame a real one. They are ~11.4s at
// 30 fps, cross-faded end-to-start and interpolated across the wrap, so
// the player loops them itself and nothing ever seeks once the layer is
// up. Anything that changes PLAYBACK_RATE must retime the clips to match,
// or the shadow changes speed.
//
// There used to be a "breath" here as well — a JS-timer cycle that ramped
// the rate between 8/11 and 1.0 every ~16.6s. It never ran: its effect
// gated on a flag it did not list as a dependency, so it bailed out once
// before the fade and was never asked again, and the opening 8/11 was the
// only rate any reader saw. Making it run would have meant ~25 live
// `playbackRate` writes per ramp, each one a resync of the media pipeline
// mid-decode, which is the opposite of smooth. The look that was signed
// off is the steady pace, and that is what the retime preserves.
// ---------------------------------------------------------------------------

/** The one playback rate. The clip's own speed is the right one — see
 *  above — and 1.0x is the only rate at which the browser presents every
 *  source frame without resampling the timeline. */
const PLAYBACK_RATE = 1;

// ---------------------------------------------------------------------------
// The masking drift.
//
// The whole layer travels a slow figure eight on the compositor, under
// both the video and the poster, at display refresh, so the composite is
// never completely static between one decoded frame and the next.
//
// It is deliberately a whisper. Raising it far enough to stand in for the
// clip's own motion was tried, and the figure eight then reads as exactly
// what it is: the picture sliding one way and coming back. Below a pixel
// or so a second there is no direction to notice — only a layer that is
// never quite still.
//
// It translates and nothing else: a pure translation is the one transform
// a compositor can replay without re-rasterising the video underneath it,
// and an animated scale showed up as extra dropped frames for a swell no
// one could see.
// ---------------------------------------------------------------------------

/** Overscale, so the pan can never drag an edge into view. 4.5% of
 *  reserve on each side is ~14px even on a 320pt phone, twice what the
 *  pan below asks for. The shadow is a blurred wash, so the slight
 *  enlargement costs the image nothing. */
const MASK_SCALE = 1.09;
/** Pan amplitude in points. Peak speed (2π·A/period) is ~1.5 px/s: enough
 *  that the composite keeps changing while a video frame is held, small
 *  and slow enough that the turn at each end of the figure cannot be
 *  seen. Anything near 30pt reads as the layer sliding back and forth. */
const MASK_PAN_X = 7;
const MASK_PAN_Y = 5;
/** One full figure of the drift. It has to stay clear of a whole-number
 *  ratio against the other rhythm on this layer, or the eye is handed a
 *  beat to learn: the clip loops every ~11.4s, and 27s is 2.38 loops,
 *  clear of both a whole and a half multiple. Vertical runs at twice the
 *  frequency, so the path is a slow figure eight rather than a line. */
const MASK_PERIOD_MS = 27000;

/**
 * The figure eight, sampled into keyframes. It is a CSS animation rather
 * than a shared value driven from JS: this runs on the UI thread on
 * native and as a real `@keyframes` rule on web, so the layer keeps
 * moving at display refresh without asking the JS thread for a frame —
 * which is the whole point of it, since it exists to cover the moments
 * the video has nothing new to show. Sampled every 2%: the segments are
 * linear, but at fifty samples a turn the corners between them are far
 * below anything the eye resolves. (Scale stays last in the list, so the
 * pan is measured in screen points rather than being magnified by it.)
 */
const MASK_KEYFRAMES = Object.fromEntries(
  Array.from({ length: 51 }, (_, i) => {
    const turn = (i / 50) * 2 * Math.PI;
    return [
      `${i * 2}%`,
      {
        transform: [
          // physical-direction: the palm shadow's drift is scenery, not
          // layout; it does not mirror.
          { translateX: Math.sin(turn) * MASK_PAN_X },
          { translateY: Math.sin(2 * turn) * MASK_PAN_Y },
          { scale: MASK_SCALE },
        ],
      },
    ];
  }),
);
const maskDrift = {
  animationName: MASK_KEYFRAMES,
  animationDuration: MASK_PERIOD_MS,
  animationIterationCount: 'infinite',
  // Linear: an eased repeat would slow to nothing at every turn, which is
  // the very stillness this exists to prevent.
  animationTimingFunction: 'linear',
} as const;

/** How long to wait for a fully buffered clip before showing it anyway.
 *  A browser that never reports a complete range — or a fetch that
 *  stalls — must not cost the reader the shadow entirely; a clip that
 *  arrives late and hitches once is still better than a still. Only the
 *  browser waits for a buffer; it is here because the deadline below must
 *  come after it. */
export const BUFFER_WAIT_MAX_MS = 8000;
/** How long, from asking for the clip, the layer waits to hear from the
 *  player before bringing the poster in alone. Past the buffer wait, so
 *  a slow fetch that does complete still arrives as the moving clip. */
const ARRIVAL_DEADLINE_MS = BUFFER_WAIT_MAX_MS + 2000;

/** Where the clip stands, as the layer sees it. */
type ClipState = 'pending' | 'ready' | 'failed';

/** What the layer hands the player it mounts. */
export interface ClipPlayerProps {
  source: number;
  onSettle: (state: Exclude<ClipState, 'pending'>) => void;
}

const always = () => true;

/**
 * The ambient "shadow on wall" loop behind the empty chat screen: a
 * heavily compressed monochrome clip that drifts under the sunlit-paper
 * surface. It is felt more than seen — low opacity, muted, no controls.
 *
 * The layer is strictly additive: the paper paints first and nothing
 * here blocks it. The shadow then arrives as one event — nothing at all
 * until the page has settled and the clip is fully buffered, rewound to
 * the poster's frame and already moving, then a single fade of the
 * whole layer to its ambient strength. Where no clip is coming (reduced
 * motion, data saver, a player error) the poster arrives in that same
 * fade instead, as a still. When
 * `dismissed` flips on (first prompt sent, or the screen loses focus to
 * a conversation) the whole layer fades out and the player is torn
 * down; when it flips back off — the reader returned to the home
 * screen — the layer quietly eases back in.
 */
export function AmbientLayer({
  dismissed,
  poster,
  source,
  clipKind,
  platform,
  apiLevel,
  settled = true,
  allowsVideo = always,
  edgeStyle = null,
  Player,
}: {
  dismissed: boolean;
  /** The still, and the clip it is the first frame of. */
  poster: number;
  source: number;
  clipKind: Clip;
  /** What the compositing rules in `lib/ambientNight.ts` ask about. */
  platform: Platform;
  apiLevel?: number;
  /** Whether the page has stopped working; nothing starts before. A
   *  native app is already up by the time this mounts. */
  settled?: boolean;
  /** Whether the clip may be fetched. Asked on each render. */
  allowsVideo?: () => boolean;
  /** Worn by the layer itself, outside the drift. */
  edgeStyle?: ViewStyle | null;
  /** Plays the clip, and says when it is ready to be seen. It is mounted as a
   *  component, so pass one defined at module level: a new one on each render
   *  would tear the player down and start the clip over. */
  Player: React.ComponentType<ClipPlayerProps>;
}) {
  const scheme = useScheme();
  const reducedMotion = useReducedMotion();

  // Day lays the clip straight onto the paper: the wall is close enough
  // to the stone the page is made of to disappear into it, and the
  // fronds darken it. Night reaches the same place by multiplying — the
  // wall is multiply's identity and drops out, the fronds pull the page
  // toward the well. `lib/ambientNight.ts` holds the reasoning, the
  // measured grade, and the platform matrix; all this does is wear it.
  const treatment = ambientTreatment({
    dark: scheme === 'dark',
    clip: clipKind,
    platform,
    apiLevel,
  });
  // Nothing to draw: a platform that cannot subtract would paint the
  // near-white wall over the page, which is the defect, not the layer.
  const silent = treatment.kind === 'omit';
  const ambientOpacity = silent ? 0 : treatment.opacity;
  // Both the poster and the video hang below this view, so the still,
  // the reduced-motion path and the data-saver path all wear the same
  // grade — the video fades in over a frame already treated like it.
  const ambientStyle: ViewStyle | null =
    treatment.kind === 'night'
      ? {
          mixBlendMode: treatment.blend,
          ...(treatment.filter ? { filter: treatment.filter } : null),
        }
      : null;

  // Nothing here starts until the page has settled, and then the video
  // waits a little longer still, so its download and decode do not
  // compete with the page's last work either.
  const videoExpected =
    settled && !silent && !reducedMotion && allowsVideo();
  const [videoWanted, setVideoWanted] = useState(false);
  useEffect(() => {
    if (!videoExpected) return;
    const handle = setTimeout(() => setVideoWanted(true), 600);
    return () => clearTimeout(handle);
  }, [videoExpected]);

  // What the player has to say about itself: nothing yet, ready to be
  // seen (buffered, on the poster's frame, moving), or failed — in which
  // case the poster arrives alone.
  const [clip, setClip] = useState<ClipState>('pending');

  // And a deadline on hearing it. A phone can neither load the clip nor
  // report an error — iOS Low Power Mode refuses muted autoplay and
  // defers the fetch, and expo-video only reports ready once frames are
  // held — and a layer waiting on that would never show at all, poster
  // included. So past the deadline the poster arrives alone, as it does
  // for a failure. A clip that comes good later (a tap can start it)
  // still takes over: it surfaces on the very frame the poster shows.
  useEffect(() => {
    if (!videoWanted || dismissed || clip !== 'pending') return;
    const handle = setTimeout(
      () => setClip((now) => (now === 'pending' ? 'failed' : now)),
      ARRIVAL_DEADLINE_MS,
    );
    return () => clearTimeout(handle);
  }, [videoWanted, dismissed, clip]);

  // Once the fade-out finishes, unmount everything so the decoder and
  // texture are released while a conversation is on screen; coming
  // back remounts the player, which has to earn its arrival again.
  const [gone, setGone] = useState(false);
  useEffect(() => {
    if (!dismissed) {
      setGone(false);
      return;
    }
    setClip('pending');
    const handle = setTimeout(() => setGone(true), 500);
    return () => clearTimeout(handle);
  }, [dismissed]);

  // The one fade (see AMBIENT.layerIn). Held at nothing until the page
  // is done working and, where a clip is coming, until it is ready —
  // so the poster never shows first and then gives way to the clip.
  // Eased at both ends on the way in, so there is no frame where the
  // shadow appears; dismissal is a real exit and takes the exit curve.
  const shown =
    settled && !dismissed && (videoExpected ? clip !== 'pending' : true);
  // Reanimated's CSS transition props, which its typings will not let
  // share a style array with the plain view styles around them.
  const layerFade = {
    opacity: shown ? ambientOpacity : 0,
    transitionProperty: 'opacity',
    transitionDuration: `${shown ? AMBIENT.layerIn : AMBIENT.layerOut}ms`,
    transitionTimingFunction: shown ? EASE_IN_OUT_CSS : EASE_OUT_CSS,
  } as unknown as ViewStyle;
  if (gone || silent) return null;

  return (
    <Animated.View
      style={[
        StyleSheet.absoluteFill,
        ambientStyle,
        // Outside the drifting wrapper below, so the fade stays put
        // against the glass while the picture moves under it.
        edgeStyle,
        layerFade,
      ]}
      // Fade the layer as one picture. Android otherwise hands this
      // opacity to each child separately, and a TextureView is opaque by
      // default: its draw replaces what is under it instead of blending,
      // so the paper is erased and the shadow lands on black (#540).
      // Android only; iOS and the web always composite the group.
      needsOffscreenAlphaCompositing
      pointerEvents="none"
    >
      {/* The masking drift (see MASK_* above). Wrapping the poster as
          well as the video means the still underneath moves with the
          clip rather than sliding against it. */}
      <Animated.View
        style={[
          StyleSheet.absoluteFill,
          reducedMotion ? null : maskDrift,
        ]}
      >
        <Image
          source={poster}
          style={StyleSheet.absoluteFill}
          contentFit="cover"
          transition={0}
        />
        {videoWanted && !dismissed && (
          <Player
            // A new source (crossing the desktop breakpoint) is a new
            // player, which has to earn its arrival like the first.
            key={source}
            source={source}
            onSettle={setClip}
          />
        )}
      </Animated.View>
    </Animated.View>
  );
}

/** Long enough for a rewound frame to be decoded and painted before
 *  anything starts dissolving toward it. */
const SEEK_SETTLE_MS = 200;

/** The player for a clip, and what it has said about itself so far. */
export function useClipPlayer(source: number) {
  const player = useVideoPlayer(source, (p) => {
    // The player owns the wrap: the clip runs through its end and comes
    // back to the start on its own, since seeking mid-motion would hitch.
    // The one seek this file performs happens before the layer is up,
    // while there is nothing on screen — see `useClipArrival`.
    //
    // The rate is set once, here, and never again (see PLAYBACK_RATE). It
    // is written rather than left to the default so no player can start
    // at anything else.
    p.loop = true;
    p.muted = true;
    p.playbackRate = PLAYBACK_RATE;
  });

  const { status } = useEvent(player, 'statusChange', {
    status: player.status,
  });

  // Backgrounding stops playback entirely — no decode — and coming back
  // to the foreground plays on from wherever the clip was.
  const [foreground, setForeground] = useState(
    () => AppState.currentState !== 'background',
  );
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) =>
      setForeground(next !== 'background'),
    );
    return () => sub.remove();
  }, []);

  // Readiness is latched: once the player has been able to play, it
  // counts as ready for good. The loop seek at the end of the clip drops
  // the element back to "loading" for a few milliseconds, and a live
  // `status === 'readyToPlay'` check turned that flicker into a full
  // teardown and restart of playback at every wrap.
  // A real failure is the one status worth listening to: without this the
  // latch above would keep playback wanted, and the watchdog retrying,
  // against a player that has nothing left to give.
  //
  // Playing counts as ready even if the status never says so. A phone
  // browser can hold an element at "loading" while it is demonstrably
  // running — it buffers on its own schedule and reports late — and the
  // layer would then stay invisible over a clip that is already
  // drifting, which is indistinguishable from the still it replaced.
  const { isPlaying } = useEvent(player, 'playingChange', {
    isPlaying: player.playing,
  });
  const [ready, setReady] = useState(
    () => status === 'readyToPlay' || player.playing,
  );
  useEffect(() => {
    if (status === 'readyToPlay' || isPlaying) setReady(true);
  }, [status, isPlaying]);
  // A failure is latched like readiness is: a player that has errored is
  // done, whatever it reports afterwards, and never counts as ready —
  // not even when the buffer wait times out and primes it regardless.
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (status === 'error') setFailed(true);
  }, [status]);

  return { player, foreground, isPlaying, ready, failed };
}

/**
 * Takes a clip whose buffer is whole to the moment it may be seen, and
 * tells the layer. Returns whether it is there.
 */
export function useClipArrival({
  player,
  clipBuffered,
  ready,
  failed,
  onSettle,
}: {
  player: VideoPlayer;
  clipBuffered: boolean;
  ready: boolean;
  failed: boolean;
  onSettle: ClipPlayerProps['onSettle'];
}): boolean {
  // The clip, run or not to fill its buffer, is stopped and wound back to
  // the frame the poster is showing.
  //
  // The poster *is* the clip's first frame, so the clip arrives exactly
  // where the still underneath it is, and the reduced-motion and error
  // paths show the same picture the clip starts from. Left wherever the
  // warm-up happened to stop, the shadow would surface already a second
  // into its pass — and if the clip ever failed after that, fall back to
  // a still a second behind it.
  //
  // Seeking is safe here for the same reason the web's warm-up is: nothing
  // is on screen. The wait afterwards is for that frame to be decoded and
  // painted before the layer begins to fade up over it.
  const [primed, setPrimed] = useState(false);
  useEffect(() => {
    if (!clipBuffered || primed) return;
    try {
      player.pause();
      player.currentTime = 0;
    } catch {
      // Released player — a remount will prime a fresh one.
    }
    const handle = setTimeout(() => setPrimed(true), SEEK_SETTLE_MS);
    return () => clearTimeout(handle);
  }, [clipBuffered, primed, player]);

  // Ready to be seen: able to play, holding the whole clip, back on the
  // poster's frame, and not failed. From here it moves — and it moves
  // from the first frame of the layer's fade, so the shadow surfaces
  // already drifting rather than as a still that then lurches into
  // motion. A failure after this point takes it away again, and the
  // poster underneath carries the layer.
  const running = ready && primed && !failed;

  // Tell the layer.
  useEffect(() => {
    if (running) onSettle('ready');
  }, [running, onSettle]);
  useEffect(() => {
    if (failed) onSettle('failed');
  }, [failed, onSettle]);

  return running;
}

/**
 * Plays the clip while it should be playing, and starts it again when
 * something else stops it.
 *
 * `play` must be stable between renders (`useCallback` on the player): the
 * effects below depend on it, and a new one each time would pause and restart
 * the clip on every render.
 */
export function useKeepPlaying({
  player,
  play,
  isPlaying,
  live,
  foreground,
  running,
  wantPlaying,
}: {
  player: VideoPlayer;
  /** Starts the clip. Keeps its identity while `player` does, see above. */
  play: () => void;
  isPlaying: boolean;
  /** Whether the player may be asked to play at all. */
  live: boolean;
  foreground: boolean;
  running: boolean;
  /** Whether the clip is meant to be moving right now: once it is ready
   *  to be seen and, on the web, during the warm-up. Not in between,
   *  while it waits on its first frame. */
  wantPlaying: boolean;
}): void {
  // Playback, once the clip is ready to be seen. `running` is a dependency
  // here like everything else the effect reads: the breath cycle this
  // replaced gated on it without listing it, so it bailed out once before
  // the fade and never ran at all. Unmounting, dismissing the layer, or
  // backgrounding the app pauses the clip; coming back plays it on.
  useEffect(() => {
    if (!live || !foreground || !running) return;
    try {
      play();
    } catch {
      // Released player — nothing left to drive.
    }
    return () => {
      try {
        player.pause();
      } catch {
        // Released — nothing to stop.
      }
    };
  }, [live, foreground, running, player, play]);

  // Watchdog: the system can pause a muted ambient player behind our
  // back (audio-session interruptions around the keyboard on iOS,
  // autoplay policy inside the workspace preview iframe, app
  // backgrounding). So any stop while the clip is meant to be running is
  // a stall: start it again. `wantPlaying` is what stops this fighting
  // the one pause that is deliberate — the rewind onto the poster's
  // frame, which the watchdog would otherwise undo a quarter of a second
  // later, before that frame was ever painted.
  useEffect(() => {
    if (isPlaying || !live || !foreground || !wantPlaying) return;
    const handle = setTimeout(() => {
      try {
        play();
      } catch {
        // Player already released — nothing to resume.
      }
    }, 250);
    return () => clearTimeout(handle);
  }, [isPlaying, live, foreground, wantPlaying, play]);
}

/** The clip's own picture, hidden until it is `running`. */
export function ClipView({
  hostRef,
  player,
  running,
  platform,
}: {
  hostRef?: React.Ref<ViewInstance>;
  player: VideoPlayer;
  running: boolean;
  platform: Platform;
}) {
  // Hidden until it is ready to be seen, so a clip mid-warm-up never
  // shows through the poster — and hidden again for good the moment it
  // fails, leaving the poster to carry the layer alone. No fade of its
  // own: on arrival the layer above is still at nothing while this flips.
  const videoStyle = { opacity: running ? 1 : 0 };

  return (
    <Animated.View
      ref={hostRef}
      style={[StyleSheet.absoluteFill, videoStyle]}
    >
      <VideoView
        player={player}
        // On web the VideoView is a raw <video> (a replaced element):
        // absolute offsets alone leave it at its intrinsic size pinned
        // top-left instead of stretching, so the landscape clip showed
        // small over the filling poster. Explicit 100% sizing makes the
        // element itself fill so `contentFit: cover` can crop to the box.
        style={[
          StyleSheet.absoluteFill,
          { width: '100%', height: '100%' },
        ]}
        contentFit="cover"
        nativeControls={false}
        // Without this, mobile Safari refuses to play the clip in place
        // at all: an iPhone treats a bare <video> as something to be
        // taken fullscreen on a tap, so it never autoplays and the
        // shadow stays a still. The attribute is the whole permission
        // slip for inline playback (muted is the other half, and the
        // player sets that), and expo-video only writes it if it is
        // passed. It has no meaning off the web.
        playsInline
        // Ambient decor must never claim the hardware "now playing" slot.
        showsTimecodes={false}
        // Android must decode into the view hierarchy, not a SurfaceView,
        // or the night blend and grade worn by the wrapper above never
        // reach the clip and it fades in near-white over a graded
        // poster. See `videoSurfaceType` for why this is constant.
        surfaceType={videoSurfaceType(platform)}
      />
    </Animated.View>
  );
}
