import { useVideoPlayer as real, VideoView as RealView } from 'expo-video';
import React, { useRef } from 'react';
import { MODE, say, shared } from './shim-common';
export const VideoView = (p: any) => { const s = useRef(''); const now = String(p.surfaceType); if (s.current !== now) { s.current = now; say('surface ' + now); } return <RealView {...p} />; };
export function useVideoPlayer(source: any, setup: any) {
  return real(MODE === 'rest' ? null : source, (p: any) => {
    say('player made');
    setup(p);
    say(`setup loop=${p.loop} muted=${p.muted} rate=${p.playbackRate}`);
    let frozen = false;
    const play = p.play.bind(p), pause = p.pause.bind(p);
    p.play = () => { if (!frozen) { say('play'); play(); } };
    p.pause = () => { if (!frozen) { say('pause'); pause(); } };
    shared.onArrival = () => {
      if (MODE !== 'fade' && MODE !== 'playing') return;
      setTimeout(() => {
        frozen = true;
        try { pause(); p.currentTime = MODE === 'fade' ? 0.5 : 3; } catch (e) { say('freeze failed ' + e); }
        setTimeout(() => say(`frozen at ${p.currentTime} status ${p.status} playing ${p.playing}`), 800);
      }, MODE === 'fade' ? 50 : 2500);
    };
  });
}
