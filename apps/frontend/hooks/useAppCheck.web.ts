import { useEffect } from 'react';
import { startWebAsking } from '@/lib/app-check/web-schedule';

/** When a browser tab asks (#419): `web-schedule.ts` has the timing. The phones' version is `useAppCheck.ts`. */
export function useAppCheck(): void {
  useEffect(() => startWebAsking(), []);
}
