import { useEffect, useState } from 'react';
import { AppState, Platform } from 'react-native';
import { runAppCheck, useAppCheckState } from '@/lib/app-check/state';
import { startWebAsking } from '@/lib/app-check/web-schedule';

/** How often the maintenance screen asks whether it can go, on the phones. */
export const MAINTENANCE_POLL_MS = 30_000;

/**
 * When the app asks (#530): at start, on each return from the background,
 * and every 30 seconds while the maintenance screen is up and the app is in
 * front. The web has its own timing (#419, `web-schedule.ts`).
 *
 * iOS passes through `inactive` for Control Centre and system dialogs;
 * coming back from that alone is not a return.
 */
export function useAppCheck(): void {
  const maintenance = useAppCheckState().blocking === 'maintenance';
  const [away, setAway] = useState(() => AppState.currentState === 'background');

  useEffect(() => {
    if (Platform.OS === 'web') return startWebAsking();
    void runAppCheck();
    // A start in the background counts as away: the first time in front is a return.
    let left = AppState.currentState === 'background';
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'background') {
        left = true;
        setAway(true);
      } else if (next === 'active' && left) {
        left = false;
        setAway(false);
        void runAppCheck();
      }
    });
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    if (Platform.OS === 'web' || !maintenance || away) return;
    const timer = setInterval(() => void runAppCheck(), MAINTENANCE_POLL_MS);
    return () => clearInterval(timer);
  }, [maintenance, away]);
}
