package chat.ansari.app

import io.sentry.JsonSerializer
import io.sentry.SentryEvent
import io.sentry.SentryOptions
import io.sentry.protocol.SentryException
import io.sentry.protocol.SentryId
import io.sentry.protocol.SentryStackFrame
import java.io.File
import java.io.StringWriter

// Run by scripts/check-native-scrub.mjs, beside the generated EventScrub.kt:
// reads each case as the SDK's own event, scrubs it, and writes both as the
// SDK writes an event. One JSON value on each line.
private val serializer = JsonSerializer(SentryOptions())

private fun read(line: String): SentryEvent =
  serializer.deserialize(line.reader(), SentryEvent::class.java) ?: error("The SDK could not read: $line")

private fun write(event: SentryEvent?): String =
  if (event == null) "null" else StringWriter().also { serializer.serialize(event, it) }.toString()

/** What the SDK's types do not allow, but the running program does. */
@Suppress("UNCHECKED_CAST")
private val damaged: List<Pair<String, (SentryEvent) -> Unit>> = listOf(
  "exceptions that are not" to { it.exceptions = listOf("text") as List<SentryException> },
  "frames that are not" to { it.exceptions!![0].stacktrace!!.frames = listOf("text") as List<SentryStackFrame> },
  "tags with a number" to { it.tags = mapOf("event.origin" to 5) as Map<String, String> },
  // 32 characters, which is all that the SDK asks of an id.
  "an id that is text" to { it.eventId = SentryId("What is zakat, and who must pay?") },
  "contexts that are text" to { event -> listOf("app", "os", "device", "ota_updates").forEach { event.contexts.put(it, "text") } },
)

fun main(args: Array<String>) {
  val (base, events) = File(args[0]).readLines().let { it.first() to it.drop(1) }
  File(args[1]).printWriter().use { out ->
    for (line in events) {
      val event = read(line)
      val given = write(event)
      out.println("""{"given":$given,"sent":${write(EventScrub.scrub(event))}}""")
    }
    for ((name, damage) in damaged) {
      val event = read(base)
      damage(event)
      out.println("""{"name":"$name","sent":${write(EventScrub.scrub(event))}}""")
    }
  }
}
