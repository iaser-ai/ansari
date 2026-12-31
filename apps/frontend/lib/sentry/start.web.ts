// Side effect only, imported by the app entry (index.ts) right after a reset
// link's token has left the address and before the router loads, so that every
// later failure is seen (#468).
import { startWebReporting } from './web-reporter';

startWebReporting(window);
