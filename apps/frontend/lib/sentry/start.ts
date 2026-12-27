// iOS and Android. The web's half is start.web.ts. Side effect only, imported
// by the app entry (index.ts) before the router loads.
//
// `require`, and only with a configuration: the code is in the bundle already,
// so there is nothing to wait for, and a failure in the first moments must
// find it ready. Without a DSN it is never evaluated. Inside a function, so that
// a module that does not load leaves the app without reporting, not closed.
import { phoneConfig } from './config';
import { startPhoneReporting } from './phone-reporter';

/* eslint-disable @typescript-eslint/no-require-imports */
startPhoneReporting(
  () => phoneConfig(() => (require('expo-updates') as typeof import('expo-updates')).channel),
  () => require('./phone-client') as typeof import('./phone-client'),
);
