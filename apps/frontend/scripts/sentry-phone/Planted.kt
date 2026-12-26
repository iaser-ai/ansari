package __PACKAGE__

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.Process
import io.sentry.Breadcrumb
import io.sentry.Sentry
import io.sentry.SentryEvent
import io.sentry.protocol.User
import java.io.File

/**
 * For check-sentry-phone.mjs only (#534). It is put into a throwaway copy of
 * the app, never into the app: deliberate crashes, private text to search for,
 * and switches that turn one protection off at a time. A launch names what it
 * wants in a system property, as words and `name=value` pairs.
 */
object Planted {
  private val words = property("debug.ansari.plant").split(" ")
  private val markers = listOf(__MARKERS__)

  private fun property(name: String) =
    Runtime.getRuntime().exec(arrayOf("getprop", name)).inputStream.bufferedReader().readText().trim()

  fun has(word: String) = word in words

  private fun value(name: String) = words.firstOrNull { it.startsWith("$name=") }?.substringAfter("=")

  /** Another DSN, or the one that is built in. */
  fun dsn(own: String) = property("debug.ansari.dsn").ifEmpty { own }

  fun scrub(event: SentryEvent): SentryEvent? = if (has("noscrub")) event else EventScrub.scrub(event)

  /** Around the native start: how long it takes, for the script to read. */
  fun timed(context: Context, start: () -> Unit) {
    val from = System.nanoTime()
    start()
    File(context.filesDir, "planted-window").writeText(((System.nanoTime() - from) / 1000).toString())
  }

  /** Inside the counted window, before the SDK's start or after it. */
  fun fault(place: String) {
    if (value("fault") == place) {
      if (has("markers") && place == "after") {
        mark()
        // The SDK hands the scope to its part in C on another thread.
        Thread.sleep(500)
      }
      crash("segv")
    }
    if (value("fault") == "throw-$place") throw IllegalStateException(markers[0])
  }

  fun run() {
    if (has("markers")) mark()
    val kind = value("crash") ?: return
    val after = value("after")?.toDouble() ?: return crash(kind)
    Handler(Looper.getMainLooper()).postDelayed({ crash(kind) }, (after * 1000).toLong())
  }

  private fun mark() {
    val all = markers.joinToString(" ")
    Sentry.configureScope { scope ->
      markers.forEachIndexed { index, marker -> scope.setTag("planted$index", marker) }
      scope.setExtra("planted", all)
      scope.user = User().apply {
        id = markers[0]
        email = markers[2]
      }
      scope.addBreadcrumb(Breadcrumb(all))
    }
    Thread({ Thread.sleep(60_000) }, markers[1]).apply { isDaemon = true }.start()
  }

  private fun crash(kind: String) {
    when (kind) {
      "kotlin" -> throw IllegalStateException(markers[0], IllegalArgumentException(markers[1]))
      "unlisted" -> throw PlantedFailure(markers[0])
      // A bad memory access in C++ code, not an exception.
      "segv" -> {
        val field = Class.forName("sun.misc.Unsafe").getDeclaredField("theUnsafe").apply { isAccessible = true }
        val unsafe = field.get(null)
        unsafe.javaClass.getMethod("putByte", Long::class.java, Byte::class.java).invoke(unsafe, 0xdead0000L, 1.toByte())
      }
      "abort" -> {
        Process.sendSignal(Process.myPid(), 6)
        Thread.sleep(5_000)
      }
      else -> error(kind)
    }
  }
}

class PlantedFailure(message: String) : RuntimeException(message)
