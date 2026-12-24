import React from 'react';
import { BlockingScreen } from '@/components/BlockingScreen';
import { useAppCheck } from '@/hooks/useAppCheck';
import { useAppCheckState } from '@/lib/app-check/state';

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
  return blocking ? <BlockingScreen kind={blocking} /> : <>{children}</>;
}
