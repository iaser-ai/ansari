import Module from 'node:module';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { MARKERS, markersIn } from '../../tests/fixtures/sentry-markers';
import type { PhoneClient, PhoneFailure } from './phone-reporter';

/**
 * The shipped client with the real SDK, scrub and gate. Only the native module
 * is replaced, and the assertions read the bytes it was given (#534, P1).
 */
const native = vi.hoisted(() => ({
  /** The old app's files are gone, or not. */
  deleted: vi.fn(() => true),
  captureEnvelope: vi.fn((_bytes: string, _options: { hardCrashed: boolean }) => Promise.resolve(true)),
  initNativeSdk: vi.fn((_options: Record<string, unknown>) => Promise.resolve(true)),
  setContext: vi.fn(),
  release: vi.fn(() => Promise.resolve({ id: 'chat.ansari.app', version: '4.0.0', build: '7' })),
  device: vi.fn(),
}));

vi.mock('./old-app-files', () => ({ deleteOldAppFiles: native.deleted }));

vi.mock('react-native', () => {
  const Nothing = () => null;
  const RNSentry = {
    captureEnvelope: native.captureEnvelope,
    initNativeSdk: native.initNativeSdk,
    setContext: native.setContext,
    fetchNativeRelease: native.release,
    fetchNativeDeviceContexts: native.device,
  };
  const known: Record<string, unknown> = {
    NativeModules: { RNSentry },
    Platform: { OS: 'ios', constants: {}, select: (options: Record<string, unknown>) => options.ios },
    TurboModuleRegistry: { get: () => null, getEnforcing: () => null },
    StyleSheet: { create: (styles: unknown) => styles, flatten: (style: unknown) => style },
    AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) },
    Dimensions: { get: () => ({ width: 1, height: 1 }) },
    Animated: { View: Nothing, Value: class {}, timing: () => ({ start: () => {} }) },
    Easing: { out: () => () => 0, bezier: () => () => 0, in: () => () => 0 },
    PanResponder: { create: () => ({ panHandlers: {} }) },
    requireNativeComponent: () => Nothing,
    NativeEventEmitter: class {
      addListener() {
        return { remove: () => {} };
      }
    },
  };
  const names = ['Alert', 'AppRegistry', 'Appearance', 'Image', 'Keyboard', 'KeyboardAvoidingView', 'LogBox', 'Modal', 'NativeModules'];
  const parts = ['Pressable', 'SafeAreaView', 'ScrollView', 'Text', 'TextInput', 'TouchableOpacity', 'UIManager', 'View', 'findNodeHandle', 'InteractionManager'];
  return { ...Object.fromEntries([...names, ...parts].map((name) => [name, Nothing])), ...known };
});

// React Native's own files, which unused parts of the SDK take by path as they
// load. That is a `require`, which `vi.mock` does not see.
const loader = Module as unknown as { _load: (id: string, ...rest: unknown[]) => unknown };
const load = loader._load;
loader._load = (id, ...rest) =>
  id.startsWith('react-native/Libraries/') ? { default: Promise, get: () => () => null } : load(id, ...rest);
afterAll(() => {
  loader._load = load;
});

const CONFIG = { dsn: 'https://0123456789abcdef0123456789abcdef@o1.ingest.sentry.io/42', environment: 'staging' } as const;
const BUNDLE = '/var/mobile/Containers/Data/Application/0F0C2B7E-MARKER/Ansari.app/main.jsbundle';
const fetchSpy = vi.fn((_url: string, _init: { body: string }) => Promise.resolve(new Response('{}')));
const fromBase64 = (text: string) => Buffer.from(text, 'base64').toString('utf8');
const bodies = () => native.captureEnvelope.mock.calls.map(([bytes]) => fromBase64(bytes));
const parse = (body: string) => body.trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
const exceptions = (body: string) =>
  (parse(body)[2].exception as { values: (Record<string, unknown> & { stacktrace?: { frames: object[] } })[] }).values;

function failure(message: string, name = 'TypeError', extra: object = {}): Error {
  const error = Object.assign(new Error(message), { name }, extra);
  error.stack = `${name}: ${message}\n    at run (address at ${BUNDLE}:1:480)\n    at global (address at ${BUNDLE}:1:20)`;
  return error;
}
const caught = (error: unknown, mechanism: Partial<PhoneFailure['mechanism']> = {}): PhoneFailure => ({
  error,
  mechanism: { type: 'onerror', handled: false, ...mechanism },
  at: 1_790_000_000,
});

/** A client of a launch of its own. */
async function launch(mocks: Record<string, object> = {}): Promise<PhoneClient> {
  const client = await create(mocks);
  if (!client) throw new Error('nothing was started');
  return client;
}

async function create(mocks: Record<string, object> = {}): Promise<PhoneClient | null> {
  vi.resetModules();
  delete (globalThis as Record<string, unknown>).__SENTRY__;
  for (const [path, replaced] of Object.entries(mocks)) {
    vi.doMock(path, async (original) => ({ ...(await original<object>()), ...replaced }));
  }
  const { createPhoneClient } = await import('./phone-client');
  for (const path of Object.keys(mocks)) vi.doUnmock(path);
  return createPhoneClient(CONFIG);
}

beforeAll(async () => {
  vi.stubGlobal('__DEV__', false);
  await launch();
}, 60_000);

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('__DEV__', false);
  vi.stubGlobal('fetch', fetchSpy);
  native.deleted.mockReturnValue(true);
  native.initNativeSdk.mockResolvedValue(true);
  native.device.mockResolvedValue({
    user: { id: MARKERS.shareId, email: MARKERS.email },
    contexts: {
      os: { name: 'iOS', version: '27.3', kernel_version: MARKERS.answer },
      app: { app_identifier: 'chat.ansari.app', app_version: '4.0.0', app_build: '7', device_app_hash: MARKERS.nonce },
      device: { arch: 'arm64', name: MARKERS.question, simulator: true },
    },
    breadcrumbs: [{ message: MARKERS.question }],
    extra: { note: MARKERS.answer },
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('what reaches native code', () => {
  it('one event, alone, with rebuilt headers, frames, the labels and how it was caught', async () => {
    const client = await launch();
    client.capture(caught(failure('one', 'TypeError', { status: 503 })));
    await client.flush(1_000);
    expect(bodies()).toHaveLength(1);
    const [header, item, event, ...more] = parse(bodies()[0]);
    expect(more).toEqual([]);
    expect(Object.keys(header).sort()).toEqual(['event_id', 'sdk', 'sent_at']);
    expect(item).toEqual({ type: 'event', content_type: 'application/json', length: expect.any(Number) });
    expect(event).toMatchObject({
      timestamp: 1_790_000_000,
      // Without it Sentry does not take the frames for JavaScript.
      platform: 'javascript',
      environment: 'staging',
      release: 'chat.ansari.app@4.0.0+7',
      dist: '7',
      tags: { 'event.origin': 'javascript', error_code: '503' },
      sdk: { settings: { infer_ip: 'never' } },
      contexts: { os: { name: 'iOS', version: '27.3' }, app: { app_build: '7' }, device: { arch: 'arm64' } },
    });
    const [exception, ...others] = exceptions(bodies()[0]);
    expect(others).toEqual([]);
    expect(exception).toMatchObject({
      type: 'TypeError',
      mechanism: { type: 'onerror', handled: false },
      stacktrace: { frames: [{ function: 'global' }, { function: 'run', lineno: 1 }] },
    });
    expect(exception).not.toHaveProperty('value');
    // The SDK stores a crash to disk at once, by this flag.
    expect(native.captureEnvelope.mock.calls[0][1]).toEqual({ hardCrashed: true });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('causes come first, with their frames and no mechanism; two failures at once keep theirs', async () => {
    const client = await launch();
    const nested = () => failure('outer', 'TypeError', { cause: failure('inner', 'RangeError', { code: 'INVALID_TOKEN' }) });
    client.capture(caught(nested()));
    client.capture(caught(nested()));
    await client.flush(1_000);
    expect(bodies()).toHaveLength(2);
    for (const body of bodies()) {
      expect(exceptions(body).map((one) => [one.type, one.mechanism, one.stacktrace?.frames.length])).toEqual([
        ['RangeError', undefined, 2],
        ['TypeError', { type: 'onerror', handled: false }, 2],
      ]);
      expect(parse(body)[2].tags).toMatchObject({ error_code: 'INVALID_TOKEN' });
    }
  });

  it('a name that is not on the list is Error with a tag, and the code sent is that of the thrown error', async () => {
    const client = await launch();
    const cause = failure('inner', 'OneMarkerError', { code: 'INNER_CODE' });
    client.capture(caught(failure('outer', 'OtherMarkerError', { code: 'OUTER_CODE', cause })));
    client.capture(caught(failure('listed')));
    await client.flush(1_000);
    expect(exceptions(bodies()[0]).map(({ type }) => type)).toEqual(['Error', 'Error']);
    expect(parse(bodies()[0])[2].tags).toEqual({ 'event.origin': 'javascript', error_code: 'OUTER_CODE', name_withheld: 'true' });
    expect(parse(bodies()[1])[2].tags).toEqual({ 'event.origin': 'javascript' });
    expect(bodies()[0]).not.toContain('Marker');
  });

  it.each([['text'], [42], [{ some: 'object' }]])('%j thrown is one event', async (thrown) => {
    const client = await launch();
    client.capture(caught(thrown));
    await client.flush(1_000);
    expect(exceptions(bodies()[0])).toHaveLength(1);
    expect(bodies()[0]).not.toContain('some');
  });

  it('nothing else of the SDK gets there', async () => {
    const client = await launch();
    const Sentry = await import('@sentry/react-native');
    Sentry.captureMessage(MARKERS.question);
    Sentry.captureException(new Error(MARKERS.answer));
    Sentry.getClient()?.captureSession({ sid: MARKERS.shareId } as never);
    await client.flush(1_000);
    expect(bodies()).toEqual([]);
  });
});

describe('the markers', () => {
  const all = Object.values(MARKERS).join(' ');
  /** A message with a line on the shape of a frame. */
  const planted = () => {
    const message = `${all}\n    at ${MARKERS.nonce} (address at ${BUNDLE}:7:7)`;
    return failure(message, all, { code: MARKERS.appleCode, cause: failure(message, all, { code: MARKERS.shareId }) });
  };

  it('are nowhere in the bytes, and neither is a path', async () => {
    const client = await launch();
    client.capture(caught(planted()));
    await client.flush(1_000);
    expect(exceptions(bodies()[0]).map((one) => one.stacktrace?.frames.length)).toEqual([2, 2]);
    expect(markersIn(bodies()[0])).toEqual([]);
    expect(bodies()[0]).not.toMatch(/MARKER|Containers|\/var/);
  });

  it('are not sent as the file of a frame, or of an image', async () => {
    // As where a cut message hides a line that reads like one. The SDK puts a fixed name on each frame, so its part is left out.
    const text = MARKERS.question.replace(/[?#:]/g, '');
    const same = () => ({ name: 'RewriteFrames', processEvent: (event: object) => ({ ...event, debug_meta: { images: [{ type: 'sourcemap', code_file: text }] } }) });
    const client = await launch({ '@sentry/react-native': { createReactNativeRewriteFrames: same } });
    const error = failure('x');
    error.stack = `TypeError: x\n    at run (${text}:1:2)\n    at run (address at ${BUNDLE}:1:480)`;
    client.capture(caught(error));
    await client.flush(1_000);
    const [{ stacktrace }] = exceptions(bodies()[0]);
    expect(stacktrace?.frames).toEqual([expect.objectContaining({ filename: 'main.jsbundle' }), { function: 'run', lineno: 1, colno: 2, in_app: true }]);
    expect(bodies()[0]).not.toContain(text);
  });

  it.each(['', 'TypeError'])('are not sent when the message begins like a frame, with the name %j', async (name) => {
    const client = await launch();
    const message = `run@https://example.org/x\n    at ${MARKERS.nonce} (address at ${BUNDLE}:7:7)`;
    const error = failure(message, name);
    if (name === '') error.stack = error.stack?.slice(': '.length);
    expect(error.stack?.startsWith('run@')).toBe(name === '');
    client.capture(caught(error));
    await client.flush(1_000);
    expect(exceptions(bodies()[0])[0].stacktrace?.frames).toHaveLength(2);
    expect(markersIn(bodies()[0])).toEqual([]);
  });

  it('are not sent when the message was cut short after the error was made', async () => {
    const client = await launch();
    const error = planted();
    error.message = all.slice(0, 5);
    client.capture(caught(error));
    await client.flush(1_000);
    expect(exceptions(bodies()[0]).at(-1)?.stacktrace).toBeUndefined();
    expect(markersIn(bodies()[0])).toEqual([]);
  });

  it('the control: without the scrub, what the native side answered is sent', async () => {
    const client = await launch({ './scrub': { scrubEvent: (event: unknown) => event } });
    client.capture(caught(planted()));
    await client.flush(1_000);
    expect(markersIn(bodies()[0]).sort()).toEqual(Object.keys(MARKERS).sort());
  });

  it('the control: with the messages left on the stack, a line of one is a frame', async () => {
    const client = await launch({ './fields': { framesOf: (error: Error) => error.stack ?? '' } });
    client.capture(caught(planted()));
    await client.flush(1_000);
    expect(markersIn(bodies()[0])).toContain('nonce');
  });
});

describe("the phone's details (P20)", () => {
  const DEVICE = {
    arch: 'arm64-v8a', archs: ['arm64-v8a', 'armeabi-v7a'], simulator: true, model: 'Pixel 9', manufacturer: 'Google', brand: 'google', family: 'Pixel', memory_size: 4_104_716_288, free_memory: 2_160_013_312,
    storage_size: 6_228_115_456, free_storage: 5_052_866_560, locale: 'en_US', timezone: 'Asia/Riyadh',
  };
  const contextsOf = (body: string) => parse(body)[2].contexts as { device?: object } | undefined;
  beforeEach(() => native.device.mockResolvedValue({ contexts: { device: { ...DEVICE, id: MARKERS.shareId, name: MARKERS.question, boot_time: '2026-12-26T00:00:00Z' } } }));

  it('are thirteen fields of the device, as the system gave them, and nothing else of it', async () => {
    const client = await launch();
    client.capture(caught(failure('one')));
    await client.flush(1_000);
    expect(Object.keys(DEVICE)).toHaveLength(13);
    expect(contextsOf(bodies()[0])?.device).toEqual(DEVICE);
  });

  it("come from the SDK's device integration: without it there are none, whatever the error holds", async () => {
    const client = await launch({ '@sentry/react-native': { deviceContextIntegration: () => ({ name: 'DeviceContext' }) } });
    client.capture(caught(failure('one', 'TypeError', { ...DEVICE, contexts: { device: DEVICE } })));
    await client.flush(1_000);
    expect(bodies()).toHaveLength(1);
    expect(contextsOf(bodies()[0])?.device).toBeUndefined();
    for (const value of Object.values(DEVICE).filter((one) => typeof one !== 'boolean').map(String)) expect(bodies()[0]).not.toContain(value);
  });
});

describe('the start', () => {
  it("is after the old app's files are deleted, and once", async () => {
    await launch();
    expect(native.deleted).toHaveBeenCalledOnce();
    expect(native.initNativeSdk).toHaveBeenCalledOnce();
    expect(native.deleted.mock.invocationCallOrder[0]).toBeLessThan(native.initNativeSdk.mock.invocationCallOrder[0]);
  });

  it('does not happen when they could not be deleted: no client, and no word to native code', async () => {
    native.deleted.mockReturnValue(false);
    expect(await create()).toBeNull();
    const Sentry = await import('@sentry/react-native');
    expect(Sentry.getClient()).toBeUndefined();
    expect(native.initNativeSdk).not.toHaveBeenCalled();
  });

  it('a failure before native code is up waits for it, and then goes once, with the details of the phone', async () => {
    let up = (_started: boolean) => {};
    native.initNativeSdk.mockReturnValue(new Promise((resolve) => (up = resolve)));
    const client = await launch();
    client.capture(caught(failure('early')));
    let flushed = false;
    const flushing = Promise.resolve(client.flush(1_000)).then(() => (flushed = true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect([native.captureEnvelope.mock.calls.length, native.device.mock.calls.length, flushed]).toEqual([0, 0, false]);
    up(true);
    await flushing;
    expect(bodies()).toHaveLength(1);
    expect(parse(bodies()[0])[2]).toMatchObject({
      timestamp: 1_790_000_000,
      release: 'chat.ansari.app@4.0.0+7',
      contexts: { os: { name: 'iOS', version: '27.3' }, app: { app_build: '7' } },
    });
  });

  it('what was captured is kept as it was, whatever happens to the error while it waits', async () => {
    let up = (_started: boolean) => {};
    native.initNativeSdk.mockReturnValue(new Promise((resolve) => (up = resolve)));
    const client = await launch();
    const error = failure('early');
    client.capture(caught(error));
    error.stack = '';
    up(true);
    await client.flush(1_000);
    expect(exceptions(bodies()[0])[0].stacktrace?.frames).toHaveLength(2);
  });

  it.each([
    ['answers no', () => Promise.resolve(false)],
    ['fails', () => Promise.reject(new Error('gone'))],
  ])('a native half that %s: what waited is let go, and nothing holds the app open', async (_label, answer) => {
    native.initNativeSdk.mockImplementation(answer);
    const client = await launch();
    client.capture(caught(failure('x')));
    await client.flush(60_000);
    expect(native.captureEnvelope).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('a native module that fails takes nothing down', async () => {
    native.release.mockRejectedValueOnce(new Error('gone'));
    native.device.mockRejectedValueOnce(new Error('gone'));
    const client = await launch();
    client.capture(caught(failure('x')));
    await client.flush(1_000);
    expect(bodies()).toHaveLength(1);
  });
});

/**
 * Everything native code is given (P7). A native crash is sent as Sentry made
 * it, so this object decides what it holds, and an update can change it. A new
 * option, one that is gone and one with another value each fail here.
 *
 * On purpose, nothing here takes out the phone's language, its time zone
 * (Android) or the app's permissions (Android): the owner decided on 2026-12-27
 * that native crashes keep them. It is not a gap.
 */
describe('the options', () => {
  const OFF = [
    'sendDefaultPii', 'sendClientReports', 'attachStacktrace', 'attachScreenshot', 'attachViewHierarchy',
    'reportAccessibilityIdentifier', 'enableLogs', 'enableAutoConsoleLogs', 'enableMetrics', 'patchGlobalPromise',
    'enableAutoSessionTracking', 'enableCaptureFailedRequests', 'spotlight', 'enableAutoPerformanceTracing',
    'enableAppStartTracking', 'enablePreWarmedAppStartTracing', 'enableNativeFramesTracking', 'enableStallTracking',
    'enableTurboModuleTracking', 'enableUserInteractionTracing', 'propagateTraceparent',
    'enableAutoBreadcrumbTracking', 'enableNetworkBreadcrumbs', 'enableNetworkEventBreadcrumbs',
    'enableActivityLifecycleBreadcrumbs', 'enableAppLifecycleBreadcrumbs', 'enableSystemEventBreadcrumbs',
    'enableAppComponentBreadcrumbs', 'enableAppHangTracking', 'enableWatchdogTerminationTracking', 'enableMetricKit',
    'enableMetricKitRawPayload', 'enableNdkAppHangTracking', 'enableTombstone', 'enableHistoricalTombstoneReporting',
    'enableAnrFingerprinting', 'enableMemoryIntrospection', 'enableSwizzling', 'enableNetworkTracking',
    'enableFileIOTracing', 'enableCoreDataTracing', 'enableTimeToFullDisplayTracing',
    'enablePersistingTracesWhenCrashing', 'enableGraphQLOperationTracking', 'enableSigtermReporting',
    'enableNativeNagger',
  ];

  it('are these and no others', async () => {
    await launch();
    expect(native.initNativeSdk.mock.calls[0][0]).toEqual({
      ...Object.fromEntries(OFF.map((name) => [name, false])),
      maxBreadcrumbs: 0,
      replaysSessionSampleRate: 0,
      replaysOnErrorSampleRate: 0,
      dsn: CONFIG.dsn,
      environment: 'staging',
      // Native crashes, with their threads.
      enableNative: true,
      autoInitializeNativeSdk: true,
      enableNativeCrashHandling: true,
      enableNdk: true,
      attachThreads: true,
      // For JavaScript alone.
      defaultIntegrations: false,
      parentSpanIsAlwaysRootSpan: true,
      onReady: expect.any(Function),
      transport: expect.any(Function),
      stackParser: expect.any(Function),
      // What the SDK adds.
      maxQueueSize: 30,
      transportOptions: { bufferSize: 30 },
      sdkVersion: '8.28.1',
      _metadata: {
        sdk: {
          name: 'sentry.javascript.react-native',
          version: '8.28.1',
          packages: [{ name: 'npm:@sentry/react-native', version: '8.28.1' }],
          settings: { infer_ip: 'never' },
        },
      },
      defaultSidecarUrl: 'http://localhost:8969/stream',
      devServerUrl: '',
    });
  });

  it('and these integrations of the SDK run, no others', async () => {
    await launch();
    const Sentry = await import('@sentry/react-native');
    const options = Sentry.getClient()?.getOptions() as { integrations: { name: string }[]; beforeSend?: unknown };
    expect(options.integrations.map(({ name }) => name)).toEqual([
      'LinkedErrors', 'Release', 'EventOrigin', 'DeviceContext', 'ExpoContext', 'RewriteFrames', 'DebugMeta',
    ]);
    expect(options.beforeSend).toBeTypeOf('function');
  });
});
