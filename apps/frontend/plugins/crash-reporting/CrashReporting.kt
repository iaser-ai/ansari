package __PACKAGE__

import android.content.Context
import android.util.Log
import io.sentry.android.core.SentryAndroidOptions
import io.sentry.react.RNSentrySDK
import java.io.File

/**
 * Starts the native Sentry SDK at launch, before JavaScript (#534).
 * Generated from plugins/crash-reporting/ by plugins/with-crash-reporting.js.
 */
object CrashReporting {
  /**
   * Starts of one build that may fail to reach their end before that build
   * stops trying. A fault in the SDK's C code cannot be caught.
   */
  private const val MAX_UNFINISHED_STARTS = 2

  fun start(context: Context) {
    try {
      // Not part of a backup, so neither file reaches another phone.
      val files = context.noBackupFilesDir
      removeOldAppFiles(context, File(files, "crash-reporting-old-app-files-removed"))

      val counter = File(files, "crash-reporting-unfinished-starts")
      val build = BuildConfig.VERSION_CODE.toString()
      val unfinished = unfinishedStarts(counter, build)
      if (unfinished >= MAX_UNFINISHED_STARTS) return
      write(counter, "${unfinished + 1} $build")
      RNSentrySDK.init(context) { options -> configure(options) }
      counter.delete()
    } catch (error: Throwable) {
      // The app goes on without native reporting. Only the kind is logged.
      Log.e("CrashReporting", "The native start failed: ${error.javaClass.name}")
    }
  }

  private fun configure(options: SentryAndroidOptions) {
    options.setBeforeSend { event, _ -> EventScrub.scrub(event) }

    options.isSendDefaultPii = false
    options.isEnableAutoSessionTracking = false
    options.isSendClientReports = false
    options.logs.isEnabled = false
    options.metrics.isEnabled = false
    options.isAnrEnabled = false
    options.isAttachAnrThreadDump = false
    options.isReportHistoricalAnrs = false
    options.isEnableNdkAppHangTracking = false
    options.isTombstoneEnabled = false
    options.isAttachRawTombstone = false
    options.isReportHistoricalTombstones = false
    options.isMemoryLimiterEnabled = false
    options.isReportHistoricalMemoryLimiterExits = false
    // It serves only the reports about an earlier exit, and writes to disk.
    options.isEnableScopePersistence = false
    options.isAttachScreenshot = false
    options.isAttachViewHierarchy = false
    options.sessionReplay.sessionSampleRate = null
    options.sessionReplay.onErrorSampleRate = null
    options.profilesSampleRate = null
    options.profilesSampler = null
    options.profileSessionSampleRate = null
    options.anrProfilingSampleRate = null
    options.isStartProfilerOnAppStart = false
    options.isEnableAppStartProfiling = false
    options.tracesSampleRate = null
    options.tracesSampler = null
    options.isEnableAutoActivityLifecycleTracing = false
    options.isEnableStandaloneAppStartTracing = false
    options.isEnableTimeToFullDisplayTracing = false
    options.isEnableUserInteractionTracing = false
    options.isEnableFramesTracking = false
    options.isPropagateTraceparent = false
    options.maxBreadcrumbs = 0
    options.isEnableActivityLifecycleBreadcrumbs = false
    options.isEnableAppLifecycleBreadcrumbs = false
    options.isEnableAppComponentBreadcrumbs = false
    options.isEnableSystemEventBreadcrumbs = false
    options.isEnableSystemEventBreadcrumbsExtras = false
    options.isEnableNetworkEventBreadcrumbs = false
    options.isEnableUserInteractionBreadcrumbs = false
    options.isEnableRootCheck = false
    options.isAttachServerName = false
    options.isEnableSpotlight = false

    options.isEnableNdk = true
    // All threads, as on iOS: the main one shows what the app was doing.
    options.isAttachThreads = true

    options.environment = "__ENVIRONMENT__"
    // The SDK adds it to every report but that of a crash in C code.
    options.dist = BuildConfig.VERSION_CODE.toString()
    // Last. The SDK goes on when this function throws, with what was set so
    // far; without a DSN it does not start.
    options.dsn = "__DSN__"
  }

  /**
   * The released 3.x app has the same app id, so this one finds its files:
   * waiting reports, screen recordings and crash records. They are deleted
   * once, before the SDK can read them.
   */
  private fun removeOldAppFiles(context: Context, flag: File) {
    if (flag.exists()) return
    val folder = File(context.cacheDir, "sentry")
    // Without the flag, the next launch tries again.
    if (folder.exists() && !folder.deleteRecursively()) return
    write(flag, "")
  }

  private fun unfinishedStarts(counter: File, build: String): Int {
    val parts = try {
      counter.readText().split(" ", limit = 2)
    } catch (_: Exception) {
      return 0
    }
    return if (parts.size == 2 && parts[1] == build) parts[0].toIntOrNull() ?: 0 else 0
  }

  /**
   * With the system's kernel when this returns, whatever then happens to the
   * process. A write that fails does not stop the start.
   */
  private fun write(file: File, text: String) {
    try {
      val next = File(file.path + ".new")
      next.writeText(text)
      next.renameTo(file)
    } catch (_: Exception) {
    }
  }
}
