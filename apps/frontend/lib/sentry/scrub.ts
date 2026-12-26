import { causes, losesName, matching, read, safeName, safeValue } from './fields';
import { ROUTES } from './route';

/**
 * The one description of what an error report may contain (#468).
 *
 * The event is REBUILT from the fields named here, so whatever is not named is
 * not sent, a field a later SDK version adds included. The app carries
 * people's questions, their email, tokens, and links whose id opens a
 * conversation; an error's message can quote any of them, so no message is
 * ever sent. The input is `unknown` on purpose: nothing about its shape is
 * trusted.
 */

type Fields = Record<string, unknown>;

/** `web` maps addresses; `native` cuts every path to its last component. */
export type ScrubPlatform = 'web' | 'native';

/** The SDK follows at most this many errors through `cause`. */
export const MAX_EXCEPTIONS = 5;
const MAX_FRAMES = 100;
const MAX_IMAGES = 1000;
const MAX_ARCHS = 8;

const WORD = /^[A-Za-z0-9_.:-]{1,64}$/;
const VERSION = /^[A-Za-z0-9_.@+-]{1,100}$/;
const HEX_ID = /^[0-9a-f]{32}$/i;
const ADDRESS = /^0x[0-9a-f]{1,16}$/i;
const DEBUG_ID = /^[0-9a-f-]{32,48}$/i;
/** What a phone says about its system and the app: `iOS`, `27.3`, `chat.ansari.app`. */
const LABEL = /^[\p{L}\p{N} _.,()+/-]{1,80}$/u;
/** A JavaScript function's name. No spaces of its own: a computed key can be any text. */
const JS_FUNCTION = /^(?:(?:async|new|get|set|static) )*[\w$.<>#?*[\]]{1,160}(?: \[as [\w$]{1,80}\])?$/;
const NATIVE_FUNCTION = /^[^\n\r]{1,512}$/;
/** The name of a source file or a library: `main.jsbundle`, `libc++_shared.so`, `base.apk!libhermes.so`. */
const NATIVE_FILE = /^[A-Za-z0-9 _.+!-]{1,200}$/;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const PLATFORMS = ['javascript', 'cocoa', 'java', 'native'];
const ORIGINS = ['ios', 'android', 'javascript'];
const LEVELS = ['fatal', 'error', 'warning', 'info', 'debug'];

const integer = (value: unknown) => (Number.isSafeInteger(value) ? (value as number) : undefined);
const flag = (value: unknown) => (typeof value === 'boolean' ? value : undefined);
const oneOf = (value: unknown, allowed: readonly string[]) => (allowed.includes(value as string) ? (value as string) : undefined);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const address = (value: unknown) => matching(value, ADDRESS) ?? integer(value);

/** The object without its undefined fields, or undefined when none is left. */
function only(fields: Fields): Fields | undefined {
  const entries = Object.entries(fields).filter(([, value]) => value !== undefined);
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

/** One of the app's own files in the web export. */
const BUNDLE_FILE = /^\/_expo\/static\/js\/web\/[A-Za-z0-9_.[\]()+-]{1,200}\.js$/;

/**
 * Where a frame or an image comes from.
 *
 * Web: one of the app's own bundle files, without host, query or fragment;
 * anything else is `<page>`, since an error in an inline script is placed at
 * the page's address (`/share/<id>`, `/auth/apple?code=…`). Frames and images
 * go through this same function, so the names Sentry matches stay equal.
 *
 * Native: the last component of the path. The rest names the app's container,
 * which identifies one installation.
 */
export function safeFile(value: unknown, platform: ScrubPlatform): string | undefined {
  if (typeof value !== 'string' || value === '') return undefined;
  if (value === '<anonymous>' || value === '[native code]' || value === 'native') return value;
  if (platform === 'web') {
    const path = value.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, '').replace(/[?#].*$/s, '');
    return BUNDLE_FILE.test(path) ? `app://${path}` : '<page>';
  }
  const name = value.replace(/[?#].*$/s, '').split(/[\\/]/).pop() ?? '';
  const file = matching(name, NATIVE_FILE);
  if (!file) return undefined;
  return value.startsWith('app://') ? `app:///${file}` : file;
}

/** Whether a phone's native code made it, and not JavaScript. */
const isNative = (kind: string | undefined, platform: ScrubPlatform) =>
  platform === 'native' && kind !== undefined && kind !== 'javascript';

/** `of` is the event's platform: the native SDKs leave it out of most frames. */
function frame(input: unknown, platform: ScrubPlatform, of: string | undefined): Fields {
  const kind = oneOf(read(input, 'platform'), PLATFORMS);
  const native = isNative(kind ?? of, platform);
  const name = read(input, 'function');
  return (
    only({
      function: matching(name, native ? NATIVE_FUNCTION : JS_FUNCTION) ?? (name === undefined ? undefined : '?'),
      filename: safeFile(read(input, 'filename'), platform),
      abs_path: safeFile(read(input, 'abs_path'), platform),
      lineno: integer(read(input, 'lineno')),
      colno: integer(read(input, 'colno')),
      module: matching(read(input, 'module'), /^[A-Za-z0-9_$.]{1,200}$/),
      in_app: flag(read(input, 'in_app')),
      platform: kind,
      ...(native && {
        package: safeFile(read(input, 'package'), platform),
        instruction_addr: address(read(input, 'instruction_addr')),
        symbol_addr: address(read(input, 'symbol_addr')),
        image_addr: address(read(input, 'image_addr')),
      }),
    }) ?? {}
  );
}

function stacktrace(input: unknown, platform: ScrubPlatform, of: string | undefined): Fields | undefined {
  // The newest frames are last.
  const frames = list(read(input, 'frames')).slice(-MAX_FRAMES);
  return frames.length > 0 ? { frames: frames.map((one) => frame(one, platform, of)) } : undefined;
}

/** How it was caught. Its description, data and other details can quote the exception. */
function mechanism(input: unknown): Fields | undefined {
  const signal = integer(read(read(read(input, 'meta'), 'signal'), 'number'));
  const type = matching(read(input, 'type'), WORD);
  // Sentry refuses a mechanism without a type.
  if (type === undefined) return undefined;
  const meta = signal === undefined ? undefined : { signal: { number: signal } };
  return only({ type, handled: flag(read(input, 'handled')), meta });
}

/** The exceptions, and whether one of them lost its name. */
function exceptions(event: unknown, hint: unknown, platform: ScrubPlatform): { values: Fields[]; nameWithheld: boolean } {
  const inputs = list(read(read(event, 'exception'), 'values')).slice(-MAX_EXCEPTIONS);
  const of = oneOf(read(event, 'platform'), PLATFORMS);
  // The SDK copies neither `code` nor `status`, so they come from the errors
  // themselves. It lists the causes first and the thrown error last.
  const errors = causes(read(hint, 'originalException'), MAX_EXCEPTIONS);
  let nameWithheld = false;
  const values = inputs.map((input, index) => {
    const thrown = index === inputs.length - 1;
    const error = errors[inputs.length - 1 - index];
    const original = read(error, 'name');
    const reported = read(input, 'type');
    const given = safeName(reported);
    // The SDK calls a DOMException without a stack `Error`, and puts its name
    // only in the message. So the thrown error, the last one, is asked itself.
    const type = given === 'Error' && thrown ? safeName(original) : given;
    if (type === 'Error' && (losesName(reported) || (thrown && losesName(original)))) nameWithheld = true;
    // The last one is the thrown error. Any other may be one that an
    // AggregateError lists, so only a cause of the same name is it: the name
    // it had, since two that are not on the list are both `Error` here.
    const same = error !== undefined && (thrown ? safeName(original) === type : original === reported);
    const value = same ? safeValue(error) : safeValue({ message: read(input, 'value') });
    return (
      only({
        type,
        // What a native crash says of itself is never a code of ours.
        value: isNative(of, platform) ? undefined : value,
        thread_id: integer(read(input, 'thread_id')),
        mechanism: mechanism(read(input, 'mechanism')),
        stacktrace: stacktrace(read(input, 'stacktrace'), platform, of),
      }) ?? {}
    );
  });
  return { values, nameWithheld };
}

/** Native crashes only. A thread's name is free text. */
function threads(event: unknown, platform: ScrubPlatform): Fields | undefined {
  if (platform !== 'native') return undefined;
  const of = oneOf(read(event, 'platform'), PLATFORMS);
  const values = list(read(read(event, 'threads'), 'values')).map(
    (input) =>
      only({
        id: integer(read(input, 'id')),
        crashed: flag(read(input, 'crashed')),
        current: flag(read(input, 'current')),
        main: flag(read(input, 'main')),
        stacktrace: stacktrace(read(input, 'stacktrace'), platform, of),
      }) ?? {},
  );
  return values.length > 0 ? { values } : undefined;
}

/** What Sentry needs to apply source maps and native symbols. */
function debugMeta(event: unknown, platform: ScrubPlatform): Fields | undefined {
  const images = list(read(read(event, 'debug_meta'), 'images'))
    .slice(0, MAX_IMAGES)
    .map(
      (input) =>
        only({
          type: matching(read(input, 'type'), WORD),
          debug_id: matching(read(input, 'debug_id'), DEBUG_ID),
          code_id: matching(read(input, 'code_id'), /^[0-9a-f-]{1,80}$/i),
          code_file: safeFile(read(input, 'code_file'), platform),
          debug_file: safeFile(read(input, 'debug_file'), platform),
          image_addr: address(read(input, 'image_addr')),
          image_size: integer(read(input, 'image_size')),
          image_vmaddr: address(read(input, 'image_vmaddr')),
          arch: matching(read(input, 'arch'), WORD),
          // Android names its mapping file by it; without it no Java or Kotlin
          // name can be read back.
          uuid: platform === 'native' && read(input, 'type') === 'proguard' ? matching(read(input, 'uuid'), UUID) : undefined,
        }) ?? {},
    );
  return images.length > 0 ? { images } : undefined;
}

function tags(event: unknown, platform: ScrubPlatform, nameWithheld: boolean): Fields | undefined {
  const input = read(event, 'tags');
  const route = read(input, 'route');
  return only({
    route: platform === 'web' && (route === 'unknown' || (ROUTES as readonly unknown[]).includes(route)) ? route : undefined,
    // Says that a name is missing and nothing about it, so that the list can grow.
    name_withheld: nameWithheld ? 'true' : undefined,
    // A launch on which the native SDK was not started. The one value it has.
    native_start: platform === 'native' ? oneOf(read(input, 'native_start'), ['skipped']) : undefined,
    'event.origin': oneOf(read(input, 'event.origin'), ORIGINS),
    'expo.updates.update_id': matching(read(input, 'expo.updates.update_id'), DEBUG_ID),
    'expo.updates.channel': matching(read(input, 'expo.updates.channel'), WORD),
    'expo.updates.runtime_version': matching(read(input, 'expo.updates.runtime_version'), WORD),
  });
}

function contexts(event: unknown): Fields | undefined {
  const input = read(event, 'contexts');
  const label = (context: string, key: string) => matching(read(read(input, context), key), LABEL);
  const device = read(input, 'device');
  const archs = list(read(device, 'archs'))
    .slice(0, MAX_ARCHS)
    .filter((arch) => matching(arch, WORD) !== undefined);
  return only({
    device: only({
      arch: matching(read(device, 'arch'), WORD),
      // Android's list of what the processor can run.
      archs: archs.length > 0 ? archs : undefined,
      simulator: flag(read(device, 'simulator')),
    }),
    os: only({
      name: label('os', 'name'),
      version: label('os', 'version'),
      // Apple's names the system alone. Android's can hold the phone's model.
      build: /^i(?:Pad)?OS$/.test(label('os', 'name') ?? '') ? label('os', 'build') : undefined,
    }),
    app: only({
      app_identifier: label('app', 'app_identifier'),
      app_version: label('app', 'app_version'),
      app_build: label('app', 'app_build'),
    }),
    ota_updates: only({
      update_id: matching(read(read(input, 'ota_updates'), 'update_id'), DEBUG_ID),
      channel: matching(read(read(input, 'ota_updates'), 'channel'), WORD),
      runtime_version: matching(read(read(input, 'ota_updates'), 'runtime_version'), WORD),
    }),
  });
}

/**
 * The event as it may be sent, or null when it must not be: it holds no
 * exception, or something went wrong here. `hint` is the SDK's, for the
 * original error.
 */
export function scrubEvent(event: unknown, hint: unknown, platform: ScrubPlatform): Fields | null {
  try {
    const { values, nameWithheld } = exceptions(event, hint, platform);
    if (values.length === 0) return null;
    const timestamp = read(event, 'timestamp');
    return (
      only({
        event_id: matching(read(event, 'event_id'), HEX_ID),
        timestamp: typeof timestamp === 'number' && Number.isFinite(timestamp) ? timestamp : undefined,
        platform: oneOf(read(event, 'platform'), PLATFORMS),
        level: oneOf(read(event, 'level'), LEVELS),
        release: matching(read(event, 'release'), VERSION),
        dist: matching(read(event, 'dist'), VERSION),
        environment: matching(read(event, 'environment'), /^(?:development|staging|production)$/),
        sdk: only({
          name: matching(read(read(event, 'sdk'), 'name'), WORD),
          version: matching(read(read(event, 'sdk'), 'version'), VERSION),
        }),
        exception: { values },
        threads: threads(event, platform),
        debug_meta: debugMeta(event, platform),
        tags: tags(event, platform, nameWithheld),
        contexts: contexts(event),
      }) ?? null
    );
  } catch {
    return null;
  }
}
