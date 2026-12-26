import Foundation
import RNSentry
import Sentry

/// Starts the native Sentry SDK at launch, before JavaScript (#534).
/// Generated from plugins/crash-reporting/ by plugins/with-crash-reporting.js.
enum CrashReporting {
  /// Starts of one build that may fail to reach their end before that build
  /// stops trying. A fault inside the SDK's start cannot be caught in Swift.
  private static let maxUnfinishedStarts = 2

  static func start() {
    let files = stateFolder()
    removeOldAppFiles(flag: files.appendingPathComponent("old-app-files-removed"))

    let counter = files.appendingPathComponent("unfinished-starts")
    let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? ""
    let unfinished = unfinishedStarts(in: counter, of: build)
    if unfinished >= maxUnfinishedStarts { return }
    write("\(unfinished + 1) \(build)", to: counter)
    startSentry()
    try? FileManager.default.removeItem(at: counter)
  }

  private static func startSentry() {
    // Not RNSentrySDK.start: without a sentry.options.json in the app it
    // crashes at launch.
    let options = Options()
    RNSentryStart.update(withReactDefaults: options)

    // Until the native scrub exists, nothing native is sent.
    options.beforeSend = { _ in nil }

    options.sendDefaultPii = false
    options.enableAutoSessionTracking = false
    options.sendClientReports = false
    options.enableLogs = false
    options.enableMetrics = false
    options.enableMetricKit = false
    options.enableMetricKitRawPayload = false
    options.enableAppHangTracking = false
    options.enableWatchdogTerminationTracking = false
    options.enableMemoryIntrospection = false
    options.attachScreenshot = false
    options.attachViewHierarchy = false
    options.sessionReplay.sessionSampleRate = 0
    options.sessionReplay.onErrorSampleRate = 0
    options.configureProfiling = nil
    options.tracesSampleRate = nil
    options.tracesSampler = nil
    options.enableAutoPerformanceTracing = false
    options.enableUIViewControllerTracing = false
    options.enableUserInteractionTracing = false
    options.enablePreWarmedAppStartTracing = false
    options.enableTimeToFullDisplayTracing = false
    options.enableFileIOTracing = false
    options.enableCoreDataTracing = false
    options.maxBreadcrumbs = 0
    options.enableAutoBreadcrumbTracking = false
    options.enableNetworkBreadcrumbs = false
    options.enableNetworkTracking = false
    options.enableGraphQLOperationTracking = false
    options.enableCaptureFailedRequests = false
    options.enablePropagateTraceparent = false
    options.enableSwizzling = false
    options.enableDataSwizzling = false
    options.enableFileManagerSwizzling = false
    options.enableSpotlight = false

    options.environment = "__ENVIRONMENT__"
    options.dsn = "__DSN__"

    RNSentryStart.update(withReactFinals: options)
    RNSentryStart.start(options: options)
  }

  /// Our own folder for the counter and the flag. Not in Caches, which the
  /// system may empty, and left out of backups, so that neither reaches
  /// another phone.
  private static func stateFolder() -> URL {
    let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    var folder = support.appendingPathComponent("CrashReporting", isDirectory: true)
    try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try? folder.setResourceValues(values)
    return folder
  }

  /// The released 3.x app has the same app id, so this one finds its files:
  /// waiting reports, screen recordings and crash records. They are deleted
  /// once, before the SDK can read them.
  private static func removeOldAppFiles(flag: URL) {
    let manager = FileManager.default
    if manager.fileExists(atPath: flag.path) { return }
    let caches = manager.urls(for: .cachesDirectory, in: .userDomainMask)[0]
    for name in ["io.sentry", "SentryCrash"] {
      let folder = caches.appendingPathComponent(name, isDirectory: true)
      guard manager.fileExists(atPath: folder.path) else { continue }
      // Without the flag, the next launch tries again.
      do { try manager.removeItem(at: folder) } catch { return }
    }
    write("", to: flag)
  }

  private static func unfinishedStarts(in counter: URL, of build: String) -> Int {
    guard let text = try? String(contentsOf: counter, encoding: .utf8) else { return 0 }
    let parts = text.split(separator: " ", maxSplits: 1, omittingEmptySubsequences: false)
    guard parts.count == 2, parts[1] == build else { return 0 }
    return Int(parts[0]) ?? 0
  }

  /// With the system's kernel when this returns, whatever then happens to the
  /// process. Readable while the phone is locked, since iOS may start the app
  /// then. A write that fails does not stop the start.
  private static func write(_ text: String, to file: URL) {
    try? Data(text.utf8).write(to: file, options: [.atomic, .noFileProtection])
  }
}
