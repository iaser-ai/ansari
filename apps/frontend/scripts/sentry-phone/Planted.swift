import Foundation
import Sentry

/// For check-sentry-phone.mjs only (#534). It is put into a throwaway copy of
/// the app, never into the app: deliberate crashes, private text to search for,
/// and switches that turn one protection off at a time. A launch names what it
/// wants in the PLANT variable, as words and `name=value` pairs.
enum Planted {
  static let words = (ProcessInfo.processInfo.environment["PLANT"] ?? "").split(separator: " ").map(String.init)
  static let markers = [__MARKERS__]

  static func has(_ word: String) -> Bool { words.contains(word) }

  static func value(_ name: String) -> String? {
    words.first { $0.hasPrefix(name + "=") }.map { String($0.dropFirst(name.count + 1)) }
  }

  static func scrub(_ event: Event) -> Event? {
    has("noscrub") ? event : EventScrub.scrub(event)
  }

  /// Around the native start: how long it takes, for the script to read.
  static func timed(_ start: () -> Void) {
    let from = DispatchTime.now().uptimeNanoseconds
    start()
    let microseconds = (DispatchTime.now().uptimeNanoseconds - from) / 1000
    let folder = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
    try? "\(microseconds)".write(to: folder.appendingPathComponent("planted-window"), atomically: true, encoding: .utf8)
  }

  /// A real fault inside the counted window, before the SDK's start or after it.
  static func fault(_ place: String) {
    guard value("fault") == place else { return }
    if has("markers"), place == "after" { mark() }
    crash("mach")
  }

  static func run() {
    if has("markers") { mark() }
    guard let kind = value("crash") else { return }
    guard let after = value("after").flatMap(Double.init) else { return crash(kind) }
    DispatchQueue.main.asyncAfter(deadline: .now() + after) { crash(kind) }
  }

  private static func mark() {
    let all = markers.joined(separator: " ")
    SentrySDK.configureScope { scope in
      for (index, marker) in markers.enumerated() { scope.setTag(value: marker, key: "planted\(index)") }
      scope.setExtra(value: all, key: "planted")
      scope.setContext(value: ["planted": all], key: "planted")
      let user = User(userId: markers[0])
      user.email = markers[2]
      scope.setUser(user)
      let crumb = Breadcrumb(level: .info, category: "planted")
      crumb.message = all
      scope.addBreadcrumb(crumb)
    }
    pthread_setname_np(markers[2])
  }

  static func crash(_ kind: String) {
    switch kind {
    case "mach": UnsafeMutablePointer<Int>(bitPattern: 0x10)!.pointee = 1
    case "signal": raise(SIGABRT)
    case "swift": fatalError(markers[0])
    case "nsexception": NSException(name: NSExceptionName(markers[2]), reason: markers[0], userInfo: ["planted": markers[1]]).raise()
    case "nsrange": NSException(name: .rangeException, reason: markers[0]).raise()
    case "cpp": plantedCpp(markers[0])
    default: preconditionFailure()
    }
  }
}

@_silgen_name("planted_cpp") private func plantedCpp(_ message: UnsafePointer<CChar>)
