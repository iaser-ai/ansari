import RealAnimated, { useReducedMotion as realReduced } from 'react-native-reanimated';
import React, { useRef } from 'react';
import { StyleSheet } from 'react-native';
import { MODE, say, shared } from './shim-common';
export const useReducedMotion = () => realReduced();
const View = React.forwardRef((p: any, ref: any) => {
  const style: any = { ...StyleSheet.flatten(p.style) };
  const last = useRef('');
  if (style.transitionDuration) {
    const { backgroundColor, ...rest } = style;
    const now = `layer opacity=${style.opacity} ${style.transitionDuration} ${style.transitionTimingFunction} blend=${style.mixBlendMode} filter=${style.filter} group=${p.needsOffscreenAlphaCompositing} pointer=${p.pointerEvents}`;
    if (last.current !== now) { last.current = now; say(now); if (style.opacity > 0) shared.onArrival?.(); }
    if (MODE === 'fade' && style.opacity > 0) { style.transitionDuration = '1200000ms'; style.transitionDelay = '-600000ms'; }
  } else if (style.animationName) {
    if (MODE !== 'free') { style.animationPlayState = 'paused'; style.animationDelay = '-9000ms'; }
    if (!last.current) { last.current = 'x'; say(`drift ${style.animationDuration} ${style.animationIterationCount} ${style.animationTimingFunction} ${JSON.stringify(style.animationName['30%'])}`); }
  } else if (last.current !== String(style.opacity)) { last.current = String(style.opacity); say('inner opacity=' + style.opacity); }
  return <RealAnimated.View {...p} ref={ref} style={style} />;
});
export default { View };
