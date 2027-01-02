import React, { useCallback } from 'react';
import { Platform } from 'react-native';
import {
  AmbientLayer,
  ClipView,
  useClipArrival,
  useClipPlayer,
  useKeepPlaying,
  type ClipPlayerProps,
} from '@/components/AmbientLayer';
import { portraitClip } from '@/components/ambient-sources';

// The ambient layer on a phone: one clip, in H.264, already in the app.
// iOS and Android differ only in what `lib/ambientNight.ts` is asked.
// The browser's version is `AmbientVideo.web.tsx`.
const PLATFORM = Platform.OS === 'android' ? 'android' : 'ios';
const API_LEVEL =
  Platform.OS === 'android' ? Number(Platform.Version) : undefined;

export function AmbientVideo({ dismissed }: { dismissed: boolean }) {
  return (
    <AmbientLayer
      dismissed={dismissed}
      poster={portraitClip.poster}
      source={portraitClip.mp4}
      clipKind="portrait"
      platform={PLATFORM}
      apiLevel={API_LEVEL}
      Player={NativeClipPlayer}
    />
  );
}

/**
 * Mounted only once the screen is interactive and the reader hasn't
 * opted out. Unmounting releases the player via useVideoPlayer's own
 * cleanup, which stops decode work the moment the layer is dismissed.
 *
 * It never shows itself: it says when it is ready to be seen — or that
 * it never will be — and the layer above runs the one fade.
 */
function NativeClipPlayer({ source, onSettle }: ClipPlayerProps) {
  const { player, foreground, isPlaying, ready, failed } =
    useClipPlayer(source);
  const play = useCallback(() => player.play(), [player]);

  const running = useClipArrival({
    player,
    // `readyToPlay` already means playable through here, and no buffered
    // range is surfaced to check.
    clipBuffered: true,
    ready,
    failed,
    onSettle,
  });
  useKeepPlaying({
    player,
    play,
    isPlaying,
    live: ready && !failed,
    foreground,
    running,
    wantPlaying: running,
  });

  return <ClipView player={player} running={running} platform={PLATFORM} />;
}
