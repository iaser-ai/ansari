package chat.ansari.app

import android.content.Context
import android.os.Handler
import android.os.Looper
import io.sentry.Sentry
import java.io.File
import java.lang.reflect.Modifier
import org.json.JSONObject

/**
 * For check-sentry-phone.mjs only (#534). It is put into a throwaway copy of
 * the app, never into the app: deliberate crashes with private text, and what
 * the SDK's options are in native code. A launch finds what it is asked for in a
 * file, as words and `name=value` pairs.
 */
object Planted {
  private val markers = listOf(__MARKERS__)
  private val main = Handler(Looper.getMainLooper())

  /** At the start of the app, before React Native. */
  fun run(context: Context) {
    val file = File(context.filesDir, "planted-words")
    val words = if (file.exists()) file.readText().trim().split(" ") else emptyList()
    fun value(name: String) = words.firstOrNull { it.startsWith("$name=") }?.substringAfter("=")
    // Takes out what drops the native copy of a fatal JavaScript error.
    if ("nodrop" in words) whenStarted { (Sentry.getCurrentScopes().options.ignoredExceptionsForType as MutableSet<*>).clear() }
    if ("options" in words) whenStarted { writeOptions(context) }
    val kind = value("crash") ?: return
    when (val after = value("after")) {
      null -> crash(kind)
      // As soon as the SDK runs, as if its start had failed.
      "start" -> whenStarted { crash(kind) }
      // Once the app has run for a while.
      "up" -> whenStarted { main.postDelayed({ crash(kind) }, 3_000) }
      else -> main.postDelayed({ crash(kind) }, (after.toDouble() * 1000).toLong())
    }
  }

  private fun crash(kind: String) {
    val all = markers.joinToString(" ")
    when (kind) {
      "kotlin" -> throw IllegalStateException(all, IllegalArgumentException(all))
      // A bad memory access in C++ code, not an exception.
      "segv" -> {
        val field = Class.forName("sun.misc.Unsafe").getDeclaredField("theUnsafe").apply { isAccessible = true }
        val unsafe = field.get(null)
        unsafe.javaClass.getMethod("putByte", Long::class.java, Byte::class.java).invoke(unsafe, 0xdead0000L, 1.toByte())
      }
      else -> error(kind)
    }
  }

  private fun whenStarted(then: () -> Unit) {
    main.postDelayed({ if (Sentry.isEnabled()) then() else whenStarted(then) }, 10)
  }

  /** Every number and switch among the options that the running SDK has. */
  private fun writeOptions(context: Context) {
    val found = JSONObject()
    fun read(from: Any, prefix: String) {
      for (method in from.javaClass.methods) {
        val name = Regex("^(?:is|get)([A-Z].*)$").find(method.name)?.groupValues?.get(1) ?: continue
        if (method.parameterCount > 0 || Modifier.isStatic(method.modifiers)) continue
        val type = method.returnType
        if (!(type.isPrimitive && type != Void.TYPE) && !Number::class.java.isAssignableFrom(type) && type != java.lang.Boolean::class.java) continue
        found.put(prefix + name.replaceFirstChar { it.lowercase() }, method.invoke(from) ?: JSONObject.NULL)
      }
    }
    val options = Sentry.getCurrentScopes().options
    read(options, "")
    read(options.sessionReplay, "sessionReplay.")
    read(options.logs, "logs.")
    read(options.metrics, "metrics.")
    val file = File(context.filesDir, "planted-options.part")
    file.writeText(found.toString())
    file.renameTo(File(context.filesDir, "planted-options"))
  }
}
