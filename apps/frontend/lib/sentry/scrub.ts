import { causes, codeOf, losesName, matching, read, safeName } from './fields';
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
 *
 * Only what JavaScript catches comes here, on the web and on the phones. A
 * native crash never does: what of it is stored, the rules in the Sentry
 * project decide.
 */

type Fields = Record<string, unknown>;

/** `web` maps addresses; `phone` cuts every path to its last component, and says which phone it is. */
export type ScrubPlatform = 'web' | 'phone';

/** The SDK follows at most this many errors through `cause`. */
export const MAX_EXCEPTIONS = 5;
const MAX_FRAMES = 100;
const MAX_IMAGES = 1000;
const MAX_ARCHS = 8;

const WORD = /^[A-Za-z0-9_.:-]{1,64}$/;
const VERSION = /^[A-Za-z0-9_.@+-]{1,100}$/;
const HEX_ID = /^[0-9a-f]{32}$/i;
const DEBUG_ID = /^[0-9a-f-]{32,48}$/i;
/** What a phone says about its system and the app: `iOS`, `27.3`, `chat.ansari.app`. */
const LABEL = /^[\p{L}\p{N} _.,()+/-]{1,80}$/u;
/** A JavaScript function's name. No spaces of its own: a computed key can be any text. */
const JS_FUNCTION = /^(?:(?:async|new|get|set|static) )*[\w$.<>#?*[\]]{1,160}(?: \[as [\w$]{1,80}\])?$/;
/**
 * The two files that a phone's JavaScript is in. No other: a message that was cut
 * where its next line reads like a frame (`framesOf`) could be a file's name. As
 * a function's name, one word without spaces can still pass, on the web too.
 */
const PHONE_FILES = ['main.jsbundle', 'index.android.bundle'];
/** A phone's model, maker, brand or family: `iPhone18,3`, `Pixel 9`. */
const DEVICE_NAME = /^[A-Za-z0-9][A-Za-z0-9 ,._+()-]{0,39}$/;
/** `en_US`, `zh-Hans-CN`. */
const LOCALE = /^[A-Za-z][A-Za-z0-9_-]{1,34}$/;
/** `UTC`, `Asia/Riyadh`, `America/Argentina/Buenos_Aires`. */
const TIME_ZONE = /^(?=.{1,64}$)[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+){0,2}$/;
const LEVELS = ['fatal', 'error', 'warning', 'info', 'debug'];

const integer = (value: unknown) => (Number.isSafeInteger(value) ? (value as number) : undefined);
/** A size in bytes. */
const size = (value: unknown) => (Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : undefined);
const flag = (value: unknown) => (typeof value === 'boolean' ? value : undefined);
const oneOf = (value: unknown, allowed: readonly string[]) => (allowed.includes(value as string) ? (value as string) : undefined);
/** The one platform and origin that a report from here has. */
const javascript = (value: unknown) => oneOf(value, ['javascript']);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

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
 * Phone: one of the two bundles, by the last component of the path. The rest names
 * the app's container, which identifies one installation. The SDK gives an
 * update's file the same name.
 */
export function safeFile(value: unknown, platform: ScrubPlatform): string | undefined {
  if (typeof value !== 'string' || value === '') return undefined;
  if (value === '<anonymous>' || value === '[native code]' || value === 'native') return value;
  if (platform === 'web') {
    const path = value.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, '').replace(/[?#].*$/s, '');
    return BUNDLE_FILE.test(path) ? `app://${path}` : '<page>';
  }
  const file = oneOf(value.split(/[\\/]/).pop(), PHONE_FILES);
  if (!file) return undefined;
  return value.startsWith('app://') ? `app:///${file}` : file;
}

function frame(input: unknown, platform: ScrubPlatform): Fields {
  const name = read(input, 'function');
  return (
    only({
      function: matching(name, JS_FUNCTION) ?? (name === undefined ? undefined : '?'),
      filename: safeFile(read(input, 'filename'), platform),
      abs_path: safeFile(read(input, 'abs_path'), platform),
      lineno: integer(read(input, 'lineno')),
      colno: integer(read(input, 'colno')),
      in_app: flag(read(input, 'in_app')),
      platform: javascript(read(input, 'platform')),
    }) ?? {}
  );
}

function stacktrace(input: unknown, platform: ScrubPlatform): Fields | undefined {
  // The newest frames are last.
  const frames = list(read(input, 'frames')).slice(-MAX_FRAMES);
  return frames.length > 0 ? { frames: frames.map((one) => frame(one, platform)) } : undefined;
}

/** How it was caught. Its description, data and other details can quote the exception. */
function mechanism(input: unknown): Fields | undefined {
  const type = matching(read(input, 'type'), WORD);
  // Sentry refuses a mechanism without a type.
  return type === undefined ? undefined : only({ type, handled: flag(read(input, 'handled')) });
}

interface Exceptions {
  values: Fields[];
  /** One of them lost its name. */
  nameWithheld: boolean;
  /** The thrown error's code, else that of the nearest cause that has one. */
  code: string | undefined;
}

/**
 * The exceptions, without a value: Sentry's rule that deletes the messages of
 * native crashes would delete a code there too, so the code goes into a tag.
 */
function exceptions(event: unknown, hint: unknown, platform: ScrubPlatform): Exceptions {
  const inputs = list(read(read(event, 'exception'), 'values')).slice(-MAX_EXCEPTIONS);
  // The SDK copies neither `code` nor `status`, so they come from the errors
  // themselves. It lists the causes first and the thrown error last.
  const errors = causes(read(hint, 'originalException'), MAX_EXCEPTIONS);
  let nameWithheld = false;
  let code: string | undefined;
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
    // Each later one is nearer to the thrown error, so its code goes first.
    if (same) code = codeOf(error) ?? code;
    return (
      only({
        type,
        mechanism: mechanism(read(input, 'mechanism')),
        stacktrace: stacktrace(read(input, 'stacktrace'), platform),
      }) ?? {}
    );
  });
  return { values, nameWithheld, code };
}

/** What Sentry needs to apply source maps. */
function debugMeta(event: unknown, platform: ScrubPlatform): Fields | undefined {
  const images = list(read(read(event, 'debug_meta'), 'images'))
    .slice(0, MAX_IMAGES)
    .map(
      (input) =>
        only({
          type: matching(read(input, 'type'), WORD),
          debug_id: matching(read(input, 'debug_id'), DEBUG_ID),
          code_file: safeFile(read(input, 'code_file'), platform),
        }) ?? {},
    );
  return images.length > 0 ? { images } : undefined;
}

function tags(event: unknown, platform: ScrubPlatform, { nameWithheld, code }: Exceptions): Fields | undefined {
  const input = read(event, 'tags');
  const route = read(input, 'route');
  return only({
    route: platform === 'web' && (route === 'unknown' || (ROUTES as readonly unknown[]).includes(route)) ? route : undefined,
    // From the errors alone: one that is on the event already is not taken over.
    error_code: code,
    // Says that a name is missing and nothing about it, so that the list can grow.
    name_withheld: nameWithheld ? 'true' : undefined,
    'event.origin': javascript(read(input, 'event.origin')),
    'expo.updates.update_id': matching(read(input, 'expo.updates.update_id'), DEBUG_ID),
    'expo.updates.channel': matching(read(input, 'expo.updates.channel'), WORD),
    'expo.updates.runtime_version': matching(read(input, 'expo.updates.runtime_version'), WORD),
  });
}

/**
 * Which phone it was, and what room it had. From the device context alone,
 * where the SDK's own integration puts what the system says: a short text from
 * anywhere else would fit these shapes too.
 */
function phoneDetails(device: unknown): Fields {
  const text = (key: string, shape: RegExp) => matching(read(device, key), shape);
  return {
    model: text('model', DEVICE_NAME),
    manufacturer: text('manufacturer', DEVICE_NAME),
    brand: text('brand', DEVICE_NAME),
    family: text('family', DEVICE_NAME),
    memory_size: size(read(device, 'memory_size')),
    free_memory: size(read(device, 'free_memory')),
    storage_size: size(read(device, 'storage_size')),
    free_storage: size(read(device, 'free_storage')),
    locale: text('locale', LOCALE),
    timezone: text('timezone', TIME_ZONE),
  };
}

function contexts(event: unknown, platform: ScrubPlatform): Fields | undefined {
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
      ...(platform === 'phone' && phoneDetails(device)),
    }),
    os: only({
      name: label('os', 'name'),
      version: label('os', 'version'),
      // Apple's names the system alone. Android's is the maker's own name for one build of one
      // phone, which says more than the model does and is not among the agreed fields.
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
    const found = exceptions(event, hint, platform);
    if (found.values.length === 0) return null;
    const timestamp = read(event, 'timestamp');
    return (
      only({
        event_id: matching(read(event, 'event_id'), HEX_ID),
        timestamp: typeof timestamp === 'number' && Number.isFinite(timestamp) ? timestamp : undefined,
        platform: javascript(read(event, 'platform')),
        level: oneOf(read(event, 'level'), LEVELS),
        release: matching(read(event, 'release'), VERSION),
        dist: matching(read(event, 'dist'), VERSION),
        environment: matching(read(event, 'environment'), /^(?:development|staging|production)$/),
        sdk: only({
          name: matching(read(read(event, 'sdk'), 'name'), WORD),
          version: matching(read(read(event, 'sdk'), 'version'), VERSION),
        }),
        exception: { values: found.values },
        debug_meta: debugMeta(event, platform),
        tags: tags(event, platform, found),
        contexts: contexts(event, platform),
      }) ?? null
    );
  } catch {
    return null;
  }
}
