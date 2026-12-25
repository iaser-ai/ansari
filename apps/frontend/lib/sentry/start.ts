// iOS and Android. The web's half is start.web.ts. Side effect only, imported
// by the app entry (index.ts) before the router loads.
//
// `require`, and only with a configuration: the SDK is in the bundle already,
// so there is nothing to wait for, and a failure in the first moments must
// find it ready. Without a DSN its code is never evaluated.
import { phoneConfig } from './config';
import { startPhoneReporting } from './phone-reporter';

// eslint-disable-next-line @typescript-eslint/no-require-imports
startPhoneReporting(phoneConfig(), () => require('./phone-client') as typeof import('./phone-client'));
