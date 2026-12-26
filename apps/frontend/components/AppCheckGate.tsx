import React, { useEffect, useState } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { router, useCanDismiss, usePathname, type Href } from 'expo-router';
import { BlockingScreen } from '@/components/BlockingScreen';
import { useAppCheck } from '@/hooks/useAppCheck';
import { useColors } from '@/hooks/useColors';
import { isConversationPath } from '@/lib/share-link';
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

/** For tests: a test that ends under the screen must not send the next one to its page. */
export function forgetKeptPage() {
  keptPage = null;
}

/** Longer than the router needs, even on a slow phone. The paper must never stay. */
export const RETURN_LIMIT_MS = 1_000;

/**
 * Goes back to the kept page once the screen has cleared. Answers whether the
 * router is still on its way: the app comes back at home first, for a frame or
 * two, and a reader of a shared conversation must not see that.
 */
function useKeptPageBack(blocking: Blocking | null): boolean {
  const [returning, setReturning] = useState(() => keptPage !== null);
  const path = usePathname();
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    return onAppBlocked(() => {
      const path = window.location.pathname;
      keptPage = isConversationPath(path) ? path : null;
      setReturning(keptPage !== null);
    });
  }, []);
  useEffect(() => {
    if (blocking || !keptPage) return;
    // The router went home in the browser's current entry, so what was behind the page still is.
    router.replace(keptPage as Href);
    keptPage = null;
    const timer = setTimeout(() => setReturning(false), RETURN_LIMIT_MS);
    return () => clearTimeout(timer);
  }, [blocking]);
  // There: a visit to home straight afterwards must not find the paper again.
  const arrived = returning && !blocking && path !== '/';
  useEffect(() => {
    if (arrived) setReturning(false);
  }, [arrived]);
  return returning && !blocking && path === '/';
}

/** The page's own colour over the app: a blank moment rather than a wrong page. */
function Paper() {
  const { background } = useColors();
  return <View style={[StyleSheet.absoluteFill, styles.paper, { backgroundColor: background }]} testID="returning" />;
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
  const returning = useKeptPageBack(blocking);
  if (blocking) return <InPlaceOfTheApp kind={blocking} />;
  return (
    <>
      {children}
      {returning ? <Paper /> : null}
    </>
  );
}

const styles = StyleSheet.create({
  paper: { zIndex: 1 },
});
