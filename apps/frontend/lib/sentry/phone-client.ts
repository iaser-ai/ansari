// The Sentry SDK on iOS and Android. The only file that names it
// (tests/sentry-imports.test.ts), and evaluated only with a DSN (start.ts).
import * as Sentry from '@sentry/react-native';
// Not exported from the package's index.
import { makeNativeTransport } from '@sentry/react-native/dist/js/transports/native';
import type { PhoneConfig } from './config';
import { causes, framesOf, read } from './fields';
import { deleteOldAppFiles } from './old-app-files';
import type { PhoneClient, PhoneFailure } from './phone-reporter';
import { MAX_EXCEPTIONS, scrubEvent } from './scrub';
import { createGate } from './transport';

type Options = NonNullable<Parameters<typeof Sentry.init>[0]>;
type ErrorEvent = Parameters<NonNullable<Options['beforeSend']>>[0];

/**
 * Everything optional is off, by name, also where that is the default: an
 * upgrade may change a default. Native code reads these too, and a native crash
 * is sent as Sentry made it: no scrub of ours sees it. phone-client.test.ts pins
 * the whole object. What only Android's manifest can turn off is in
 * plugins/crash-reporting/config.js.
 */
const SWITCHES = {
  sendDefaultPii: false,
  sendClientReports: false,
  attachStacktrace: false,
  attachScreenshot: false,
  attachViewHierarchy: false,
  reportAccessibilityIdentifier: false,
  maxBreadcrumbs: 0,
  enableLogs: false,
  enableAutoConsoleLogs: false,
  patchGlobalPromise: false,
  enableAutoSessionTracking: false,
  enableCaptureFailedRequests: false,
  replaysSessionSampleRate: 0,
  replaysOnErrorSampleRate: 0,
  spotlight: false,
  // Traces and profiles.
  enableAutoPerformanceTracing: false,
  enableAppStartTracking: false,
  enablePreWarmedAppStartTracing: false,
  enableNativeFramesTracking: false,
  enableStallTracking: false,
  enableTurboModuleTracking: false,
  enableUserInteractionTracing: false,
  propagateTraceparent: false,
  // Breadcrumbs: iOS, then Android.
  enableAutoBreadcrumbTracking: false,
  enableNetworkBreadcrumbs: false,
  enableNetworkEventBreadcrumbs: false,
  enableActivityLifecycleBreadcrumbs: false,
  enableAppLifecycleBreadcrumbs: false,
  enableSystemEventBreadcrumbs: false,
  enableAppComponentBreadcrumbs: false,
  // Reports of hangs and of ends that are no crash: iOS, then Android.
  enableAppHangTracking: false,
  enableWatchdogTerminationTracking: false,
  enableMetricKit: false,
  enableMetricKitRawPayload: false,
  enableNdkAppHangTracking: false,
  enableTombstone: false,
  enableHistoricalTombstoneReporting: false,
  enableAnrFingerprinting: false,
  // iOS: would put texts from the memory near a crash into its report.
  enableMemoryIntrospection: false,
} as const satisfies Options;

/** The same. The SDK's iOS half reads these, and its types do not have them. */
const IOS_SWITCHES = {
  enableSwizzling: false,
  enableNetworkTracking: false,
  enableFileIOTracing: false,
  enableCoreDataTracing: false,
  enableTimeToFullDisplayTracing: false,
  enablePersistingTracesWhenCrashing: false,
  enableGraphQLOperationTracking: false,
  enableSigtermReporting: false,
  enableMetrics: false,
};

/**
 * The error as the SDK may see it: its frames and its causes, no message. The
 * SDK parses a whole stack, and a message can hold a line that looks like a
 * frame (see `framesOf`). The scrub reads the real error for names and codes.
 */
function withoutMessages(error: unknown): Error {
  const copies = causes(error, MAX_EXCEPTIONS).map((one) => {
    const copy = new Error();
    // As it was: the scrub decides, and pairs an exception with its error by it.
    const name = read(one, 'name');
    copy.name = typeof name === 'string' ? name : 'Error';
    copy.stack = framesOf(one);
    return copy;
  });
  copies.forEach((copy, index) => {
    if (index > 0) copies[index - 1].cause = copy;
  });
  return copies[0];
}

/**
 * Deletes the old app's files, then starts the SDK with its native half, with
 * nothing in between. Null when they could not be deleted: then nothing of
 * Sentry runs on this launch.
 */
export function createPhoneClient(config: PhoneConfig): PhoneClient | null {
  if (!deleteOldAppFiles()) return null;
  const gate = createGate();
  let settle: (started: boolean) => void;
  const native = new Promise<boolean>((resolve) => (settle = resolve));
  Sentry.init({
    ...SWITCHES,
    ...IOS_SWITCHES,
    dsn: config.dsn,
    environment: config.environment,
    // The native half: started from here, and reporting native crashes.
    enableNative: true,
    autoInitializeNativeSdk: true,
    enableNativeCrashHandling: true,
    enableNdk: true,
    attachThreads: true,
    enableNativeNagger: false,
    onReady: ({ didCallNativeInit }) => settle(didCallNativeInit),
    // Only the integrations below. The defaults record console output,
    // requests, touches and more.
    defaultIntegrations: false,
    integrations: [
      // The browser's kind puts the thrown error last, which the scrub relies on.
      Sentry.browserLinkedErrorsIntegration({ limit: MAX_EXCEPTIONS }),
      Sentry.nativeReleaseIntegration(),
      Sentry.eventOriginIntegration(),
      Sentry.deviceContextIntegration(),
      Sentry.expoContextIntegration(),
      Sentry.createReactNativeRewriteFrames(),
      Sentry.debugMetaIntegration(),
    ],
    beforeSend: (event, hint) => {
      const failure = hint.data as PhoneFailure | undefined;
      if (!failure) return null;
      // As on the web: the thrown error is the last one, and only it was caught.
      const values = event.exception?.values?.map((value, index, { length }) => ({
        ...value,
        mechanism: index === length - 1 ? failure.mechanism : undefined,
      }));
      const scrubbed = scrubEvent(
        // The SDK names the platform in an integration that is not used here.
        { ...event, platform: 'javascript', exception: { values }, timestamp: failure.at },
        { originalException: failure.error },
        'native',
      );
      return scrubbed && gate.pass(scrubbed as unknown as ErrorEvent);
    },
    transport: (options) => gate.guard(makeNativeTransport(options)),
  });
  return {
    // Not before the native half is up: until then the SDK drops a report
    // without a word, and cannot ask for the system's and the app's details.
    // When it did not start, there is nothing that could send one.
    capture: (failure) => {
      const error = withoutMessages(failure.error);
      void native.then((started) => {
        if (started) Sentry.captureException(error, { originalException: error, data: failure });
      });
    },
    flush: async (timeout) => {
      if (await native) await Sentry.getClient()?.flush(timeout);
    },
  };
}
