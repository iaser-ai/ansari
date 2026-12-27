package chat.ansari.app

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.Process
import java.io.File

/**
 * For check-sentry-phone.mjs only (#534). It is put into a throwaway copy of
 * the app, never into the app: deliberate crashes with private text. A launch
 * finds what it is asked for in a file, as words and `name=value` pairs.
 */
object Planted {
  private val markers = listOf(__MARKERS__)

  /** At the start of the app, before React Native: at once, or `after` seconds. */
  fun run(context: Context) {
    val file = File(context.filesDir, "planted-words")
    val words = if (file.exists()) file.readText().trim().split(" ") else emptyList()
    fun value(name: String) = words.firstOrNull { it.startsWith("$name=") }?.substringAfter("=")
    val kind = value("crash") ?: return
    val after = value("after")?.toDouble() ?: return crash(kind)
    Handler(Looper.getMainLooper()).postDelayed({ crash(kind) }, (after * 1000).toLong())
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
