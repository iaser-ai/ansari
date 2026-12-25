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
 * here is left, and the app comes back at home (on the web, see `keptPage`).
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
  useKeptAddress();
  return <BlockingScreen kind={kind} />;
}

const CONVERSATION = /^\/(share|chat)\/[^/]+\/?$/;

/**
 * On the web a conversation, shared or the reader's own, keeps its address
 * (#419). The router goes home by itself when the app's screens unmount, and
 * writes that to the address bar, so without this a reload under the screen
 * loses a link that may be all its visitor has.
 *
 * The path only: a conversation's address can carry a question, which opening
 * it would send again. Any other page comes back at home, as on the phones.
 *
 * Read before the app unmounts. Kept outside the component: a takeover before
 * the first page is drawn makes the router mount the root layout, and this
 * gate, anew.
 */
let keptPage: string | null = null;

/** Under the screen: the address bar only. The router stays at home, and does not notice. */
function useKeptAddress() {
  const landed = useCanDismiss();
  const path = usePathname();
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const write = () => {
      if (keptPage) window.history.replaceState(window.history.state, '', keptPage);
    };
    // A turn later, since the router writes its own address after it has drawn,
    // and after `popstate` when it gets there by going back.
    const soon = () => {
      clearTimeout(timer);
      timer = setTimeout(write);
    };
    soon();
    window.addEventListener('popstate', soon);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('popstate', soon);
    };
  }, [landed, path]);
}

function useKeptPageBack(blocking: Blocking | null) {
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    return onAppBlocked(() => {
      const path = window.location.pathname;
      keptPage = CONVERSATION.test(path) ? path : null;
    });
  }, []);
  useEffect(() => {
    if (blocking || !keptPage) return;
    router.replace(keptPage as Href);
    keptPage = null;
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
  useKeptPageBack(blocking);
  return blocking ? <InPlaceOfTheApp kind={blocking} /> : <>{children}</>;
}
