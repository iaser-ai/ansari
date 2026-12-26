import Foundation
import Sentry

/// What a native crash report may contain (#534): the Swift copy of
/// lib/sentry/scrub.ts, for the crashes that JavaScript never sees.
/// Generated from plugins/crash-reporting/ by plugins/with-crash-reporting.js.
///
/// The event is REBUILT from the fields named here, so whatever is not named
/// is not sent. After a change here, run scripts/check-native-scrub.mjs: it
/// holds this file, the Kotlin one and scrub.ts to the same cases.
///
/// Every value is read untyped. The SDK fills these objects from a crash
/// record on disk without checking it, and a value of another type than its
/// property's would end the app if it were read as that type.
enum EventScrub {
  private struct Failure: Error {}

  private static let maxExceptions = 5
  private static let maxFrames = 100
  private static let maxImages = 1000

  /// lib/sentry/names.json.
  private static let names: Set<String> = [
    __NAMES__
  ]

  private static let word = shape("[A-Za-z0-9_.:-]{1,64}")
  private static let version = shape("[A-Za-z0-9_.@+-]{1,100}")
  private static let address = shape("0[xX][0-9A-Fa-f]{1,16}")
  private static let debugId = shape("[0-9A-Fa-f-]{32,48}")
  private static let label = shape("[\\p{L}\\p{N} _.,()+/-]{1,80}")
  private static let javascriptFunction = shape(
    "(?:(?:async|new|get|set|static) )*[A-Za-z0-9_$.<>#?*\\[\\]]{1,160}(?: \\[as [A-Za-z0-9_$]{1,80}\\])?")
  private static let nativeFunction = shape("[^\\n\\r]+")
  private static let nativeFile = shape("[A-Za-z0-9 _.+!-]{1,200}")
  private static let module = shape("[A-Za-z0-9_$.]{1,200}")
  private static let appVersion = shape("([0-9]{1,4})\\.[0-9]{1,4}(?:\\.[0-9]{1,4})?")
  private static let release = shape(
    "[A-Za-z0-9_.-]{1,80}@([0-9]{1,4})\\.[0-9]{1,4}(?:\\.[0-9]{1,4})?(?:\\+[A-Za-z0-9_.-]{1,40})?")

  private static let platforms = ["javascript", "cocoa", "java", "native"]
  private static let origins = ["ios", "android", "javascript"]
  private static let environments = ["development", "staging", "production"]
  private static let levels: [SentryLevel] = [.fatal, .error, .warning, .info, .debug]

  /// The event as it may be sent, or nil when it must not be: it holds no
  /// exception, it is a crash of the old app, or something went wrong here.
  static func scrub(_ event: Event) -> Event? {
    try? rebuilt(event)
  }

  private static func rebuilt(_ event: Event) throws -> Event {
    let context = dictionary(read(event, #keyPath(Event.context)))
    guard try isOfThisApp(event, context) else { throw Failure() }

    let of = oneOf(read(event, #keyPath(Event.platform)), platforms)
    let reported = try list(read(event, #keyPath(Event.exceptions)), of: Exception.self).suffix(maxExceptions)
    guard !reported.isEmpty else { throw Failure() }

    let out = Event()
    // The SDK's type holds a UUID and nothing else.
    if let id = read(event, #keyPath(Event.eventId)) as? SentryId { out.eventId = id }
    out.timestamp = read(event, #keyPath(Event.timestamp)) as? Date
    if let of { out.platform = of }
    if levels.contains(event.level) { out.level = event.level }
    out.releaseName = try matching(read(event, #keyPath(Event.releaseName)), version)
    out.dist = try matching(read(event, #keyPath(Event.dist)), version)
    out.environment = oneOf(read(event, #keyPath(Event.environment)), environments)
    out.sdk = try sdk(dictionary(read(event, #keyPath(Event.sdk))))
    out.exceptions = try reported.map { try exception($0, of) }
    let threads = try list(read(event, #keyPath(Event.threads)), of: SentryThread.self).map { try thread($0, of) }
    out.threads = threads.isEmpty ? nil : threads
    let images = try list(read(event, #keyPath(Event.debugMeta)), of: DebugMeta.self).prefix(maxImages).map(image)
    out.debugMeta = images.isEmpty ? nil : images
    out.tags = tags(
      dictionary(read(event, #keyPath(Event.tags))),
      nameWithheld: reported.contains { losesName(read($0, #keyPath(Exception.type))) })
    out.context = try contexts(context)
    return out
  }

  /// The released 3.x app has the same app id, and an unsent crash of it is
  /// not ours to send. The SDK gives a record without a release the one of the
  /// running app, so every version that is there must be of this app, and one
  /// must be there.
  private static func isOfThisApp(_ event: Event, _ context: [String: Any]) throws -> Bool {
    let given: [(value: Any?, shape: NSRegularExpression?)] = [
      (dictionary(context["app"])["app_version"], appVersion),
      (read(event, #keyPath(Event.releaseName)), release),
    ]
    let present = given.filter { $0.value != nil }
    if present.isEmpty { return false }
    return try present.allSatisfy { one in
      guard let major = try firstGroup(one.value, one.shape), let number = Int(major) else { return false }
      return number >= 4
    }
  }

  private static func sdk(_ input: [String: Any]) throws -> [String: Any]? {
    try only(["name": matching(input["name"], word), "version": matching(input["version"], version)])
  }

  /// No value, whatever it looks like: a native crash has no code of ours.
  private static func exception(_ input: Exception, _ of: String?) throws -> Exception {
    let out = Exception(value: nil, type: safeName(read(input, #keyPath(Exception.type))))
    out.threadId = integer(read(input, #keyPath(Exception.threadId)))
    out.mechanism = try mechanism(read(input, #keyPath(Exception.mechanism)) as? Mechanism)
    out.stacktrace = try stacktrace(read(input, #keyPath(Exception.stacktrace)), of)
    return out
  }

  private static func mechanism(_ input: Mechanism?) throws -> Mechanism? {
    guard let input, let type = try matching(read(input, #keyPath(Mechanism.type)), word) else { return nil }
    let out = Mechanism(type: type)
    out.handled = flag(read(input, #keyPath(Mechanism.handled)))
    if let meta = read(input, #keyPath(Mechanism.meta)) as? MechanismContext,
      let number = integer(dictionary(read(meta, #keyPath(MechanismContext.signal)))["number"])
    {
      let kept = MechanismContext()
      kept.signal = ["number": number]
      out.meta = kept
    }
    return out
  }

  private static func stacktrace(_ input: Any?, _ of: String?) throws -> SentryStacktrace? {
    guard let input = input as? SentryStacktrace else { return nil }
    // The newest frames are last.
    let frames = try list(read(input, #keyPath(SentryStacktrace.frames)), of: Frame.self).suffix(maxFrames)
    return frames.isEmpty ? nil : SentryStacktrace(frames: try frames.map { try frame($0, of) }, registers: [:])
  }

  /// `of` is the event's platform: the SDK leaves it out of most frames.
  private static func frame(_ input: Frame, _ of: String?) throws -> Frame {
    let kind = oneOf(read(input, #keyPath(Frame.platform)), platforms)
    let from = kind ?? of
    let native = from != nil && from != "javascript"
    let out = Frame()
    if let name = read(input, #keyPath(Frame.function)) {
      out.function = try (native ? shortLine(name) : matching(name, javascriptFunction)) ?? "?"
    }
    out.fileName = try file(read(input, #keyPath(Frame.fileName)))
    out.lineNumber = integer(read(input, #keyPath(Frame.lineNumber)))
    out.columnNumber = integer(read(input, #keyPath(Frame.columnNumber)))
    out.module = try matching(read(input, #keyPath(Frame.module)), module)
    out.inApp = flag(read(input, #keyPath(Frame.inApp)))
    out.platform = kind
    if native {
      out.package = try file(read(input, #keyPath(Frame.package)))
      out.instructionAddress = try matching(read(input, #keyPath(Frame.instructionAddress)), address)
      out.symbolAddress = try matching(read(input, #keyPath(Frame.symbolAddress)), address)
      out.imageAddress = try matching(read(input, #keyPath(Frame.imageAddress)), address)
    }
    return out
  }

  /// A thread's name is free text.
  private static func thread(_ input: SentryThread, _ of: String?) throws -> SentryThread {
    let out = SentryThread(threadId: integer(read(input, #keyPath(SentryThread.threadId))))
    out.crashed = flag(read(input, #keyPath(SentryThread.crashed)))
    out.current = flag(read(input, #keyPath(SentryThread.current)))
    out.isMain = flag(read(input, #keyPath(SentryThread.isMain)))
    out.stacktrace = try stacktrace(read(input, #keyPath(SentryThread.stacktrace)), of)
    return out
  }

  private static func image(_ input: DebugMeta) throws -> DebugMeta {
    let out = DebugMeta()
    out.type = try matching(read(input, #keyPath(DebugMeta.type)), word)
    out.debugID = try matching(read(input, #keyPath(DebugMeta.debugID)), debugId)
    out.codeFile = try file(read(input, #keyPath(DebugMeta.codeFile)))
    out.imageAddress = try matching(read(input, #keyPath(DebugMeta.imageAddress)), address)
    out.imageSize = integer(read(input, #keyPath(DebugMeta.imageSize)))
    out.imageVmAddress = try matching(read(input, #keyPath(DebugMeta.imageVmAddress)), address)
    return out
  }

  private static func tags(_ input: [String: Any], nameWithheld: Bool) -> [String: String]? {
    var out: [String: String] = [:]
    if nameWithheld { out["name_withheld"] = "true" }
    if let origin = oneOf(input["event.origin"], origins) { out["event.origin"] = origin }
    return out.isEmpty ? nil : out
  }

  private static func contexts(_ input: [String: Any]) throws -> [String: [String: Any]]? {
    let device = dictionary(input["device"])
    let os = dictionary(input["os"])
    let app = dictionary(input["app"])
    let update = dictionary(input["ota_updates"])
    let out: [String: [String: Any]?] = try [
      "device": only(["arch": matching(device["arch"], word), "simulator": flag(device["simulator"])]),
      "os": only([
        "name": matching(os["name"], label), "version": matching(os["version"], label),
        "build": matching(os["build"], label),
      ]),
      "app": only([
        "app_identifier": matching(app["app_identifier"], label), "app_version": matching(app["app_version"], label),
        "app_build": matching(app["app_build"], label),
      ]),
      "ota_updates": only([
        "update_id": matching(update["update_id"], debugId), "channel": matching(update["channel"], word),
        "runtime_version": matching(update["runtime_version"], word),
      ]),
    ]
    let kept = out.compactMapValues { $0 }
    return kept.isEmpty ? nil : kept
  }

  // MARK: One value at a time. What does not fit is left out, never repaired.

  private static func read(_ object: NSObject, _ key: String) -> Any? {
    let value = object.value(forKey: key)
    return value is NSNull ? nil : value
  }

  private static func dictionary(_ value: Any?) -> [String: Any] {
    value as? [String: Any] ?? [:]
  }

  /// A list with anything else in it is not one the SDK makes: a failure.
  private static func list<T>(_ value: Any?, of: T.Type) throws -> [T] {
    guard let value else { return [] }
    guard let list = value as? [T] else { throw Failure() }
    return list
  }

  private static func only(_ fields: [String: Any?]) -> [String: Any]? {
    let kept = fields.compactMapValues { $0 }
    return kept.isEmpty ? nil : kept
  }

  /// nil only when the pattern is wrong. The first use then throws, and every
  /// case of the check fails.
  private static func shape(_ pattern: String) -> NSRegularExpression? {
    // Not ^ and $: $ also matches before a newline at the end.
    try? NSRegularExpression(pattern: "\\A(?:\(pattern))\\z")
  }

  private static func match(_ value: Any?, _ shape: NSRegularExpression?) throws -> (String, NSTextCheckingResult)? {
    guard let shape else { throw Failure() }
    guard let text = value as? String else { return nil }
    guard let found = shape.firstMatch(in: text, range: NSRange(location: 0, length: text.utf16.count)) else { return nil }
    return (text, found)
  }

  private static func matching(_ value: Any?, _ shape: NSRegularExpression?) throws -> String? {
    try match(value, shape)?.0
  }

  private static func firstGroup(_ value: Any?, _ shape: NSRegularExpression?) throws -> String? {
    guard let (text, found) = try match(value, shape) else { return nil }
    return (text as NSString).substring(with: found.range(at: 1))
  }

  /// Counted in UTF-16 units, as JavaScript counts; a pattern counts characters.
  private static func shortLine(_ value: Any?) throws -> String? {
    guard let line = try matching(value, nativeFunction), line.utf16.count <= 512 else { return nil }
    return line
  }

  private static func oneOf(_ value: Any?, _ allowed: [String]) -> String? {
    guard let text = value as? String else { return nil }
    // By its units: Swift calls two spellings of one letter equal.
    return allowed.first { $0.utf16.elementsEqual(text.utf16) }
  }

  private static func integer(_ value: Any?) -> NSNumber? {
    guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else { return nil }
    let double = number.doubleValue
    return double == double.rounded() && abs(double) <= 9_007_199_254_740_991 ? number : nil
  }

  private static func flag(_ value: Any?) -> NSNumber? {
    (value as? NSNumber).map { NSNumber(value: $0.boolValue) }
  }

  /// The last component of the path. The rest names the app's container, which
  /// identifies one installation.
  private static func file(_ value: Any?) throws -> String? {
    guard let path = value as? String, !path.isEmpty else { return nil }
    if let fixed = oneOf(path, ["<anonymous>", "[native code]", "native"]) { return fixed }
    let whole = path as NSString
    let query = whole.rangeOfCharacter(from: CharacterSet(charactersIn: "?#"))
    let name = (query.location == NSNotFound ? whole : whole.substring(to: query.location) as NSString)
      .components(separatedBy: CharacterSet(charactersIn: "/\\")).last
    guard let file = try matching(name, nativeFile) else { return nil }
    return path.hasPrefix("app://") ? "app:///\(file)" : file
  }

  private static func safeName(_ value: Any?) -> String {
    guard let name = value as? String, isListed(name) else { return "Error" }
    return name
  }

  private static func losesName(_ value: Any?) -> Bool {
    guard let name = value as? String else { return false }
    return !name.isEmpty && !isListed(name)
  }

  /// Plain letters only: Swift calls the Kelvin sign and a K equal.
  private static func isListed(_ name: String) -> Bool {
    name.utf8.allSatisfy { $0 < 128 } && names.contains(name)
  }
}
