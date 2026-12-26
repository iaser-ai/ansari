// The Sentry SDK on iOS and Android. The only file that names it
// (tests/sentry-imports.test.ts), and evaluated only with a DSN (start.ts).
import * as Sentry from '@sentry/react-native';
// Neither is exported from the package's index.
import { makeNativeTransport } from '@sentry/react-native/dist/js/transports/native';
import { NATIVE } from '@sentry/react-native/dist/js/wrapper';

import type { PhoneConfig } from './config';
import { causes, framesOf, read } from './fields';
import type { PhoneClient, PhoneFailure } from './phone-reporter';
import { MAX_EXCEPTIONS, scrubEvent } from './scrub';
import { createGate } from './transport';

type Options = NonNullable<Parameters<typeof Sentry.init>[0]>;
type ErrorEvent = Parameters<NonNullable<Options['beforeSend']>>[0];
type MakeTransport = NonNullable<Options['transport']>;
type SentryTransport = ReturnType<MakeTransport>;

/**
 * The names the SDK gives its native half once it has been started
 * (RNSentryVersion in its iOS and Android code). Before that iOS answers with
 * the plain SDK's name, and Android with nothing.
 */
const STARTED = /react-native$/;

/** Whether the app started the native SDK on this launch; asked once. */
function nativeStarted(): Promise<boolean> {
  return Promise.resolve(NATIVE.fetchNativeSdkInfo()).then(
    (info) => STARTED.test(info?.name ?? ''),
    () => false,
  );
}

/**
 * The SDK's own transport, which hands the envelope to native code: that
 * stores it and tries again later. When the native SDK was not started, it
 * would be dropped there, so it is sent from here instead, once, and is lost
 * if the phone is offline.
 */
function makeTransport(options: Parameters<MakeTransport>[0], started: Promise<boolean>): SentryTransport {
  const native = makeNativeTransport(options);
  const send = async (envelope: Parameters<SentryTransport['send']>[0]) => {
    if (await started) return native.send(envelope);
    const [headers, items] = envelope;
    const lines = [headers, ...items.flatMap(([header, body]) => [header, body])].map((part) => JSON.stringify(part));
    await fetch(options.url, { method: 'POST', body: lines.join('\n') });
    return {};
  };
  const pending = new Set<Promise<unknown>>();
  return {
    send: (envelope) => {
      const sending = send(envelope).catch(() => ({}));
      pending.add(sending);
      void sending.then(() => pending.delete(sending));
      return sending;
    },
    flush: (timeout) =>
      Promise.race([
        Promise.all(pending).then(() => true),
        new Promise<boolean>((resolve) => {
          if (timeout) setTimeout(() => resolve(false), timeout);
        }),
      ]),
  };
}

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

export function createPhoneClient(config: PhoneConfig): PhoneClient {
  const gate = createGate();
  const started = nativeStarted();
  Sentry.init({
    dsn: config.dsn,
    environment: config.environment,
    // Never here, whatever happened to the native start: the app starts the
    // native SDK itself, with a scrub. Started from here it would have none.
    autoInitializeNativeSdk: false,
    enableNativeNagger: false,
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
    sendDefaultPii: false,
    sendClientReports: false,
    attachStacktrace: false,
    maxBreadcrumbs: 0,
    enableAutoSessionTracking: false,
    enableAutoPerformanceTracing: false,
    enableAppStartTracking: false,
    enableNativeFramesTracking: false,
    enableStallTracking: false,
    enableUserInteractionTracing: false,
    enableCaptureFailedRequests: false,
    enableLogs: false,
    beforeSend: async (event, hint) => {
      const failure = hint.data as PhoneFailure | undefined;
      if (!failure) return null;
      // As on the web: the thrown error is the last one, and only it was caught.
      const values = event.exception?.values?.map((value, index, { length }) => ({
        ...value,
        mechanism: index === length - 1 ? failure.mechanism : undefined,
      }));
      const tags = (await started) ? event.tags : { ...event.tags, native_start: 'skipped' };
      const scrubbed = scrubEvent(
        // The SDK names the platform in an integration that is not used here.
        { ...event, platform: 'javascript', tags, exception: { values }, timestamp: failure.at },
        { originalException: failure.error },
        'native',
      );
      return scrubbed && gate.pass(scrubbed as unknown as ErrorEvent);
    },
    transport: (options) => gate.guard(makeTransport(options, started)),
  });
  return {
    capture: (failure) => {
      const error = withoutMessages(failure.error);
      Sentry.captureException(error, { originalException: error, data: failure });
    },
    flush: (timeout) => Promise.resolve(Sentry.getClient()?.flush(timeout)),
  };
}
