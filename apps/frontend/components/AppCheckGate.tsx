import React, { useEffect } from 'react';
import { Platform } from 'react-native';
import { router, useCanDismiss, usePathname, type Href } from 'expo-router';
import { BlockingScreen } from '@/components/BlockingScreen';
import { useAppCheck } from '@/hooks/useAppCheck';
import { onAppBlocked, useAppCheckState, type Blocking } from '@/lib/app-check/state';

/**
 * The router is above the gate and goes on without the app: a navigation asked
 * for just before the takeover is carried out after it, and would open that
 * page, with the question in its address, when the app is back. So would the
 * address the app was started on, if no screen had been drawn yet. Whatever is
 * here is left, and the app comes back at home.
 *
 * A turn later, because the router itself goes home when the app's screens
 * unmount; leaving a page it has already left would mount the root layout anew.
 */
function InPlaceOfTheApp({ kind }: { kind: Blocking }) {
  const landed = useCanDismiss();
  const path = usePathname();
  useEffect(() => {
    if (!landed && path === '/') return;
    const timer = setTimeout(() => (landed ? router.dismissAll() : router.replace('/')));
    return () => clearTimeout(timer);
  }, [landed, path]);
  return <BlockingScreen kind={kind} />;
}

const SHARED = /^\/share\/[^/]+\/?$/;

/**
 * On the web a shared conversation comes back after the screen (#419): its
 * visitor may have nothing but that link, and going home takes it out of the
 * address bar. No other page does: a conversation's address can carry a
 * question, which opening it would send again.
 *
 * Read before the app unmounts, since the router goes home by itself then.
 * Kept outside the component: a takeover before the first page is drawn makes
 * the router mount the root layout, and this gate, anew.
 */
let sharedPage: string | null = null;

function useSharedPageBack(blocking: Blocking | null) {
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    return onAppBlocked(() => {
      const path = window.location.pathname;
      sharedPage = SHARED.test(path) ? path : null;
    });
  }, []);
  useEffect(() => {
    if (blocking || !sharedPage) return;
    router.replace(sharedPage as Href);
    sharedPage = null;
  }, [blocking]);
}

/**
 * The app, or the screen that stands in its place (#530).
 *
 * In its place, not over it: a native `Modal` (every `Sheet`) is presented
 * above any `zIndex`, and one opened later would also land above a covering
 * modal. With the app unmounted there is nothing left to be on top. The cost
 * is an unsent draft.
 *
 * So it goes directly inside the auth provider and around EVERYTHING else in
 * it, sheets and notices included (AppCheckGate.layout.test.ts). The provider
 * stays mounted, so the session is untouched.
 */
export function AppCheckGate({ children }: { children: React.ReactNode }) {
  useAppCheck();
  const { blocking } = useAppCheckState();
  useSharedPageBack(blocking);
  return blocking ? <InPlaceOfTheApp kind={blocking} /> : <>{children}</>;
}
