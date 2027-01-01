import React, { useEffect } from 'react';
import {
  I18nManager,
  Image,
  PixelRatio,
  Platform,
  StyleSheet,
  View,
  type ImageStyle,
} from 'react-native';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { useColors } from '@/hooks/useColors';
import { useScheme } from '@/hooks/useScheme';
import { night } from '@/constants/colors';
import { EASE_IN_OUT, SCREEN_FADE_MS } from '@/constants/motion';

const AnimatedImage = Animated.createAnimatedComponent(Image);

/**
 * Day lays the tile on as ink; night lifts it on as light, so the two
 * carry the same weight of texture at different opacities.
 */
const GRAIN_OPACITY = { light: 0.8, dark: 0.34 };

const grain = require('@/assets/images/grain.png');
// react-native-web doesn't tile with resizeMode="repeat"; use CSS there.
const grainUri =
  Platform.OS === 'web'
    ? ((grain as { uri?: string })?.uri ?? (grain as unknown as string))
    : null;

/**
 * Where the tile is laid on a phone. React Native gives a bundled picture
 * its own size (96 by 96) unless the style names another, and edges alone
 * do not count, so the size is named here (#643).
 *
 * iOS repeats the tile in points. Android repeats it in the screen's own
 * pixels and never enlarges it, which would leave it about a third of its
 * size. So there it is laid on a page smaller by the screen's density and
 * the page is scaled back up, from the corner it starts in (the right one
 * in a right-to-left layout). The extra 1% covers the rounding of that
 * smaller page to whole pixels; it falls outside the window.
 */
function nativeGrainArea(): ImageStyle {
  const density = PixelRatio.get();
  const size =
    Platform.OS === 'android' ? (`${100 / density + 1}%` as const) : '100%';
  return {
    position: 'absolute',
    top: 0,
    start: 0,
    width: size,
    height: size,
    ...(Platform.OS === 'android'
      ? {
          transform: [{ scale: density }],
          transformOrigin: I18nManager.isRTL ? 'top right' : 'top left',
        }
      : null),
  };
}

/**
 * The "sunlit paper" surface: warm greige background with a fine
 * film-grain tile. The grain is a tiny (96px) mostly-transparent PNG
 * repeated across the screen — it costs nothing at first paint and
 * never intercepts touches.
 *
 * `grain` can be turned off for a screen that is mostly long-form
 * reading: the tile is a texture for an empty page, and under a full
 * column of body text it only competes with the letterforms.
 *
 * The paper is mounted once, above the screens, so that turning the
 * grain off is a change to the page rather than a change *of* page. It
 * therefore fades on the same beat the screens cross-dissolve on: a cut
 * would take the texture off the whole surface in a single frame, which
 * is exactly the thing the reader notices.
 *
 * At night the tile is *lightened* onto the page rather than laid over
 * it. The grain is a dark-speckled texture: painted flat on charcoal it
 * only muddies the page into a grey haze, however low the opacity goes.
 * Screen-blending inverts its job — the speckle becomes the faintest
 * scatter of light on the paper, which is what a texture does in a dark
 * room — so it can be carried at a real opacity and still read as
 * atmosphere rather than dirt.
 */
export function PaperBackground({
  children,
  style,
  grain: showGrain = true,
}: {
  children?: React.ReactNode;
  style?: object;
  grain?: boolean;
}) {
  const colors = useColors();
  const dark = useScheme() === 'dark';
  const full = dark ? GRAIN_OPACITY.dark : GRAIN_OPACITY.light;

  const grainOpacity = useSharedValue(showGrain ? full : 0);
  useEffect(() => {
    grainOpacity.set(
      withTiming(showGrain ? full : 0, {
        duration: SCREEN_FADE_MS,
        easing: EASE_IN_OUT,
      }),
    );
  }, [full, grainOpacity, showGrain]);
  const grainFade = useAnimatedStyle(() => ({ opacity: grainOpacity.get() }));

  return (
    <View style={[styles.fill, { backgroundColor: colors.background }, style]}>
      <View style={StyleSheet.absoluteFill} pointerEvents="none">
        {Platform.OS === 'web' ? (
          <Animated.View
            style={[
              StyleSheet.absoluteFill,
              {
                backgroundImage: `url(${grainUri})`,
                backgroundRepeat: 'repeat',
                backgroundSize: '96px 96px',
                // Screen blending keeps only the tile's lighter values,
                // so the speckle lands as light on the page.
                ...(dark ? { mixBlendMode: 'screen' } : null),
              },
              grainFade,
            ]}
          />
        ) : (
          <AnimatedImage
            source={grain}
            resizeMode="repeat"
            // Native has no blend mode here, so the same idea is reached
            // by recolouring the speckle itself: the tile's alpha is
            // kept, its ink is replaced with the page's own light.
            tintColor={dark ? night.bright : undefined}
            style={[nativeGrainArea(), grainFade]}
            fadeDuration={0}
          />
        )}
      </View>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: {
    flex: 1,
  },
});
