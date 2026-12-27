import Foundation
import ObjectiveC

/// For check-sentry-phone.mjs only (#534). It is put into a throwaway copy of
/// the app, never into the app: deliberate crashes with private text, and what
/// the SDK's options are in native code. A launch finds what it is asked for in
/// a file, as words and `name=value` pairs.
enum Planted {
  private static let folder = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
  private static let words: [String] = {
    let text = try? String(contentsOf: folder.appendingPathComponent("planted-words"), encoding: .utf8)
    return (text ?? "").split(whereSeparator: \.isWhitespace).map(String.init)
  }()
  private static let markers = [__MARKERS__]

  private static func value(_ name: String) -> String? {
    words.first { $0.hasPrefix(name + "=") }.map { String($0.dropFirst(name.count + 1)) }
  }

  /// At the start of the app, before React Native.
  static func run() {
    if words.contains("nodrop") { withoutTheDrop() }
    if words.contains("options") { whenStarted { writeOptions() } }
    guard let kind = value("crash") else { return }
    switch value("after") {
    case nil: crash(kind)
    // As soon as the SDK runs, as if its start had failed.
    case "start": whenStarted { crash(kind) }
    // Once the app has run for a while.
    case "up": whenStarted { DispatchQueue.main.asyncAfter(deadline: .now() + 3) { crash(kind) } }
    case let seconds?: DispatchQueue.main.asyncAfter(deadline: .now() + Double(seconds)!) { crash(kind) }
    }
  }

  private static func crash(_ kind: String) {
    let all = markers.joined(separator: " ")
    switch kind {
    case "mach": UnsafeMutablePointer<Int>(bitPattern: 0x10)!.pointee = 1
    case "signal": raise(SIGABRT)
    case "swift": fatalError(all)
    case "nsexception": NSException(name: .genericException, reason: all, userInfo: [markers[0]: all]).raise()
    case "nsrange": NSException(name: .rangeException, reason: all).raise()
    case "cpp": plantedCpp(all)
    default: preconditionFailure()
    }
  }

  // The SDK by its names at run time: the app itself is not linked with it.
  private static func type(_ name: String, _ module: String) -> AnyObject {
    (NSClassFromString(name) ?? NSClassFromString("\(module).\(name)"))! as AnyObject
  }

  private static func whenStarted(_ then: @escaping () -> Void) {
    let sdk = type("SentrySDK", "Sentry")
    Timer.scheduledTimer(withTimeInterval: 0.01, repeats: true) { timer in
      guard sdk.value(forKey: "isEnabled") as? Bool == true else { return }
      timer.invalidate()
      then()
    }
  }

  /// Takes out what drops the native copy of a fatal JavaScript error.
  private static func withoutTheDrop() {
    let method = class_getClassMethod((type("RNSentryStart", "RNSentry") as! AnyClass), NSSelectorFromString("updateWithReactFinals:"))!
    let nothing: @convention(block) (AnyObject, NSObject) -> Void = { _, options in
      options.perform(NSSelectorFromString("setBeforeSend:"), with: nil)
    }
    method_setImplementation(method, imp_implementationWithBlock(nothing))
  }

  /// Every number and switch among the options that the running SDK has.
  private static func writeOptions() {
    let options = type("RNSentryInternal", "RNSentry").value(forKey: "options") as! NSObject
    var found: [String: Any] = [:]
    func read(_ object: NSObject, _ prefix: String) {
      var count: UInt32 = 0
      let list = class_copyPropertyList(Swift.type(of: object), &count)
      defer { free(list) }
      for index in 0..<Int(count) {
        let name = String(cString: property_getName(list![index]))
        let kind = String(cString: property_getAttributes(list![index])!).dropFirst().prefix { $0 != "," }
        guard ["B", "c", "q", "Q", "i", "I", "f", "d", "@\"NSNumber\""].contains(String(kind)) else { continue }
        found[prefix + name] = object.value(forKey: name) ?? NSNull()
      }
    }
    read(options, "")
    for name in ["sessionReplay", "experimental"] { read(options.value(forKey: name) as! NSObject, "\(name).") }
    try! JSONSerialization.data(withJSONObject: found).write(to: folder.appendingPathComponent("planted-options"), options: .atomic)
  }
}

@_silgen_name("planted_cpp") private func plantedCpp(_ message: UnsafePointer<CChar>)
