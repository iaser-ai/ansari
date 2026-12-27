import Foundation

/// For check-sentry-phone.mjs only (#534). It is put into a throwaway copy of
/// the app, never into the app: deliberate crashes with private text. A launch
/// finds what it is asked for in a file, as words and `name=value` pairs.
enum Planted {
  private static let words: [String] = {
    let folder = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
    let text = try? String(contentsOf: folder.appendingPathComponent("planted-words"), encoding: .utf8)
    return (text ?? "").split(whereSeparator: \.isWhitespace).map(String.init)
  }()
  private static let markers = [__MARKERS__]

  private static func value(_ name: String) -> String? {
    words.first { $0.hasPrefix(name + "=") }.map { String($0.dropFirst(name.count + 1)) }
  }

  /// At the start of the app, before React Native: at once, or `after` seconds.
  static func run() {
    guard let kind = value("crash") else { return }
    guard let after = value("after").flatMap(Double.init) else { return crash(kind) }
    DispatchQueue.main.asyncAfter(deadline: .now() + after) { crash(kind) }
  }

  private static func crash(_ kind: String) {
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
