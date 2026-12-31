import React, { useLayoutEffect, useRef } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { isTermsCovered, subscribeToTermsCover, useTermsCovered } from '@/lib/termsCover';

/**
 * The app, out of reach while the agreement step covers it (#484).
 *
 * Always mounted, so covering the app never remounts a screen: a question
 * typed before signing in is still in the composer afterwards.
 *
 * On the web `inert` stops focus, clicks and screen readers. On a phone the
 * app is hidden from screen readers, and the opaque cover takes the touches.
 */
export function UnderCover({ children }: { children: React.ReactNode }) {
  const box = useRef<React.ComponentRef<typeof View>>(null);
  const covered = useTermsCovered();

  // Set from the store's own notice, not from a render. A render caused by the
  // cover leaving comes after `useOverlayFocus` has given focus back, and
  // nothing inside an inert element can take it.
  useLayoutEffect(() => {
    if (Platform.OS !== 'web') return;
    const app = box.current as unknown as HTMLElement | null;
    if (!app) return;
    let returnTo: HTMLElement | null = null;

    const apply = () => {
      if (isTermsCovered()) {
        const active = document.activeElement;
        // `inert` takes focus away, so where it was is noted first.
        returnTo = active instanceof HTMLElement && app.contains(active) ? active : null;
        app.setAttribute('inert', '');
        return;
      }
      if (!app.hasAttribute('inert')) return;
      app.removeAttribute('inert');
      // The cover leaves inside a React commit, and React hears no focus event
      // during one: the field would have the caret and not know it.
      const field = returnTo;
      returnTo = null;
      queueMicrotask(() => {
        const now = document.activeElement;
        // Not out of a sheet, which stands outside the app's root.
        if (!isTermsCovered() && (now === document.body || app.parentElement?.contains(now))) field?.focus();
      });
    };

    apply();
    return subscribeToTermsCover(apply);
  }, []);

  return (
    <View
      ref={box}
      style={styles.fill}
      testID="under-cover"
      {...(Platform.OS === 'web'
        ? null
        : {
            accessibilityElementsHidden: covered,
            importantForAccessibility: covered ? 'no-hide-descendants' : 'auto',
          })}
    >
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: {
    flex: 1,
  },
});
