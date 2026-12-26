package __PACKAGE__

import io.sentry.JsonObjectReader
import io.sentry.NoOpLogger
import io.sentry.SentryEvent
import io.sentry.SentryLevel
import io.sentry.protocol.App
import io.sentry.protocol.Contexts
import io.sentry.protocol.DebugImage
import io.sentry.protocol.DebugMeta
import io.sentry.protocol.Device
import io.sentry.protocol.Mechanism
import io.sentry.protocol.OperatingSystem
import io.sentry.protocol.SdkVersion
import io.sentry.protocol.SentryException
import io.sentry.protocol.SentryStackFrame
import io.sentry.protocol.SentryStackTrace
import io.sentry.protocol.SentryThread

/**
 * What a native crash report may contain (#534): the Kotlin copy of
 * lib/sentry/scrub.ts, for the crashes that JavaScript never sees.
 * Generated from plugins/crash-reporting/ by plugins/with-crash-reporting.js.
 *
 * The event is REBUILT from the fields named here, so whatever is not named is
 * not sent. After a change here, run scripts/check-native-scrub.mjs: it holds
 * this file, the Swift one and scrub.ts to the same cases.
 */
object EventScrub {
  private const val MAX_EXCEPTIONS = 5
  private const val MAX_FRAMES = 100
  private const val MAX_IMAGES = 1000
  private const val MAX_ARCHS = 8
  private const val MAX_SAFE_INTEGER = 9_007_199_254_740_991L

  /** lib/sentry/names.json. */
  private val NAMES: Set<String> = setOf(
    __NAMES__
  )

  // Classes such as \w are written out: Android's engine reads them as Unicode.
  private val WORD = Regex("[A-Za-z0-9_.:-]{1,64}")
  private val VERSION = Regex("[A-Za-z0-9_.@+-]{1,100}")
  private val HEX_ID = Regex("[0-9A-Fa-f]{32}")
  private val ADDRESS = Regex("0[xX][0-9A-Fa-f]{1,16}")
  private val DEBUG_ID = Regex("[0-9A-Fa-f-]{32,48}")
  private val CODE_ID = Regex("[0-9A-Fa-f-]{1,80}")
  private val LABEL = Regex("[\\p{L}\\p{N} _.,()+/-]{1,80}")
  private val JS_FUNCTION =
    Regex("(?:(?:async|new|get|set|static) )*[A-Za-z0-9_\$.<>#?*\\[\\]]{1,160}(?: \\[as [A-Za-z0-9_\$]{1,80}\\])?")
  private val NATIVE_FUNCTION = Regex("[^\\n\\r]+")
  private val NATIVE_FILE = Regex("[A-Za-z0-9 _.+!-]{1,200}")
  private val MODULE = Regex("[A-Za-z0-9_\$.]{1,200}")
  private val UUID = Regex("[0-9A-Fa-f]{8}(?:-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}")
  private val APP_VERSION = Regex("([0-9]{1,4})\\.[0-9]{1,4}(?:\\.[0-9]{1,4})?")
  private val RELEASE =
    Regex("[A-Za-z0-9_.-]{1,80}@([0-9]{1,4})\\.[0-9]{1,4}(?:\\.[0-9]{1,4})?(?:\\+[A-Za-z0-9_.-]{1,40})?")

  private val PLATFORMS = listOf("javascript", "cocoa", "java", "native")
  private val ORIGINS = listOf("ios", "android", "javascript")
  private val ENVIRONMENTS = listOf("development", "staging", "production")
  private val LEVELS =
    listOf(SentryLevel.FATAL, SentryLevel.ERROR, SentryLevel.WARNING, SentryLevel.INFO, SentryLevel.DEBUG)

  /**
   * The event as it may be sent, or null when it must not be: it holds no
   * exception, it is a crash of the old app, or something went wrong here.
   */
  fun scrub(event: SentryEvent): SentryEvent? =
    try {
      rebuilt(event)
    } catch (_: Throwable) {
      null
    }

  private fun rebuilt(event: SentryEvent): SentryEvent? {
    if (!isOfThisApp(event)) return null
    val of = oneOf(event.platform, PLATFORMS)
    // The thrown one last, as Sentry reads a list. The SDK puts it first, and
    // says which is which in ids that are not sent.
    val reported = event.exceptions.orEmpty()
      .sortedByDescending { it.mechanism?.exceptionId ?: 0 }
      .takeLast(MAX_EXCEPTIONS)
    if (reported.isEmpty()) return null

    val out = SentryEvent(event.timestamp)
    event.eventId?.let { id -> if (matching(id.toString(), HEX_ID) != null) out.eventId = id }
    out.platform = of
    out.level = event.level?.takeIf { it in LEVELS }
    out.release = matching(event.release, VERSION)
    out.dist = matching(event.dist, VERSION)
    out.environment = oneOf(event.environment, ENVIRONMENTS)
    out.sdk = sdk(event.sdk)
    out.exceptions = reported.map { exception(it, of) }
    out.threads = event.threads?.map { thread(it, of) }?.ifEmpty { null }
    out.debugMeta = debugMeta(event.debugMeta)
    if (reported.any { losesName(it.type) }) out.setTag("name_withheld", "true")
    oneOf(event.getTag("event.origin"), ORIGINS)?.let { out.setTag("event.origin", it) }
    contexts(event.contexts, out.contexts)
    return out
  }

  /**
   * The released 3.x app has the same app id, and an unsent crash of it is not
   * ours to send. The SDK gives a waiting report what it lacks from the running
   * app, so every version that is there must be of this app, and one must be
   * there.
   */
  private fun isOfThisApp(event: SentryEvent): Boolean {
    val given = listOf(event.contexts.app?.appVersion to APP_VERSION, event.release to RELEASE)
      .filter { (value) -> value != null }
    return given.isNotEmpty() && given.all { (value, shape) ->
      val major = shape.matchEntire(value!!)?.groupValues?.get(1)?.toInt()
      major != null && major >= 4
    }
  }

  private fun sdk(input: SdkVersion?): SdkVersion? {
    val name = matching(input?.name, WORD) ?: return null
    val version = matching(input?.version, VERSION) ?: return null
    // One made with its constructor is written with the list of the SDK's parts
    // in this app; one that was read is written as it was read. Neither value
    // can end the string it stands in.
    val json = "{\"name\":\"$name\",\"version\":\"$version\"}"
    return SdkVersion.Deserializer().deserialize(JsonObjectReader(json.reader()), NoOpLogger.getInstance())
  }

  /** No value, whatever it looks like: a native crash has no code of ours. */
  private fun exception(input: SentryException, of: String?) = SentryException().apply {
    type = safeName(input.type)
    threadId = integer(input.threadId)
    mechanism = mechanism(input.mechanism)
    stacktrace = stacktrace(input.stacktrace, of)
  }

  private fun mechanism(input: Mechanism?): Mechanism? {
    val kind = matching(input?.type, WORD) ?: return null
    val number = ((input?.meta?.get("signal") as? Map<*, *>)?.get("number") as? Number)?.let(::integer)
    return Mechanism().apply {
      type = kind
      isHandled = input?.isHandled
      if (number != null) meta = mapOf("signal" to mapOf("number" to number))
    }
  }

  private fun stacktrace(input: SentryStackTrace?, of: String?): SentryStackTrace? {
    // The newest frames are last.
    val frames = input?.frames.orEmpty().takeLast(MAX_FRAMES)
    return if (frames.isEmpty()) null else SentryStackTrace(frames.map { frame(it, of) })
  }

  /** `of` is the event's platform: the SDK leaves it out of most frames. */
  private fun frame(input: SentryStackFrame, of: String?): SentryStackFrame {
    val kind = oneOf(input.platform, PLATFORMS)
    val from = kind ?: of
    val native = from != null && from != "javascript"
    return SentryStackFrame().apply {
      function = input.function?.let { (if (native) shortLine(it) else matching(it, JS_FUNCTION)) ?: "?" }
      filename = file(input.filename)
      absPath = file(input.absPath)
      lineno = input.lineno
      colno = input.colno
      module = matching(input.module, MODULE)
      isInApp = input.isInApp
      platform = kind
      if (native) {
        `package` = file(input.`package`)
        instructionAddr = matching(input.instructionAddr, ADDRESS)
        symbolAddr = matching(input.symbolAddr, ADDRESS)
        imageAddr = matching(input.imageAddr, ADDRESS)
      }
    }
  }

  /** A thread's name is free text. */
  private fun thread(input: SentryThread, of: String?) = SentryThread().apply {
    id = integer(input.id)
    isCrashed = input.isCrashed
    isCurrent = input.isCurrent
    isMain = input.isMain
    stacktrace = stacktrace(input.stacktrace, of)
  }

  private fun debugMeta(input: DebugMeta?): DebugMeta? {
    val images = input?.images.orEmpty().take(MAX_IMAGES).map(::image)
    return if (images.isEmpty()) null else DebugMeta().apply { this.images = images }
  }

  private fun image(input: DebugImage) = DebugImage().apply {
    type = matching(input.type, WORD)
    debugId = matching(input.debugId, DEBUG_ID)
    codeId = matching(input.codeId, CODE_ID)
    codeFile = file(input.codeFile)
    debugFile = file(input.debugFile)
    imageAddr = matching(input.imageAddr, ADDRESS)
    setImageSize(integer(input.imageSize))
    arch = matching(input.arch, WORD)
    // The mapping file's id. Without it no Java or Kotlin name can be read back.
    uuid = if (input.type == "proguard") matching(input.uuid, UUID) else null
  }

  private fun contexts(input: Contexts, out: Contexts) {
    input.device?.let { device ->
      val known = device.archs.orEmpty().take(MAX_ARCHS).mapNotNull { matching(it, WORD) }
      if (known.isNotEmpty() || device.isSimulator != null) {
        out.setDevice(Device().apply {
          archs = known.ifEmpty { null }?.toTypedArray()
          isSimulator = device.isSimulator
        })
      }
    }
    input.operatingSystem?.let { os ->
      // Not the build: its name can hold the phone's model.
      val fields = listOf(os.name, os.version).map { matching(it, LABEL) }
      if (fields.any { it != null }) {
        out.setOperatingSystem(OperatingSystem().apply {
          name = fields[0]
          version = fields[1]
        })
      }
    }
    input.app?.let { app ->
      val fields = listOf(app.appIdentifier, app.appVersion, app.appBuild).map { matching(it, LABEL) }
      if (fields.any { it != null }) {
        out.setApp(App().apply {
          appIdentifier = fields[0]
          appVersion = fields[1]
          appBuild = fields[2]
        })
      }
    }
    (input.get("ota_updates") as? Map<*, *>)?.let { update ->
      val kept = listOf("update_id" to DEBUG_ID, "channel" to WORD, "runtime_version" to WORD)
        .mapNotNull { (key, shape) -> matching(update[key], shape)?.let { key to it } }
      if (kept.isNotEmpty()) out.put("ota_updates", kept.toMap())
    }
  }

  // One value at a time. What does not fit is left out, never repaired.

  /** The whole value must be on the shape, a newline at its end included. */
  private fun matching(value: Any?, shape: Regex): String? = (value as? String)?.takeIf(shape::matches)

  /** Counted in UTF-16 units, as JavaScript counts; a pattern counts characters. */
  private fun shortLine(value: String): String? = matching(value, NATIVE_FUNCTION)?.takeIf { it.length <= 512 }

  private fun oneOf(value: String?, allowed: List<String>): String? = value?.takeIf(allowed::contains)

  private fun integer(value: Number?): Long? {
    if (value == null || value.toDouble() % 1.0 != 0.0) return null
    return value.toLong().takeIf { it in -MAX_SAFE_INTEGER..MAX_SAFE_INTEGER }
  }

  /**
   * The last component of the path. The rest can name the app's folder, which
   * identifies one installation.
   */
  private fun file(path: String?): String? {
    if (path.isNullOrEmpty()) return null
    if (path == "<anonymous>" || path == "[native code]" || path == "native") return path
    val name = path.split('?', '#', limit = 2).first().split('/', '\\').last()
    val file = matching(name, NATIVE_FILE) ?: return null
    return if (path.startsWith("app://")) "app:///$file" else file
  }

  private fun safeName(value: String?): String = value?.takeIf(NAMES::contains) ?: "Error"

  private fun losesName(value: String?): Boolean = !value.isNullOrEmpty() && value !in NAMES
}
