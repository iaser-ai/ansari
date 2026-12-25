import React, { useEffect } from 'react';
import { router, useCanDismiss, usePathname } from 'expo-router';
import { BlockingScreen } from '@/components/BlockingScreen';
import { useAppCheck } from '@/hooks/useAppCheck';
import { useAppCheckState, type Blocking } from '@/lib/app-check/state';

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
  return blocking ? <InPlaceOfTheApp kind={blocking} /> : <>{children}</>;
}
