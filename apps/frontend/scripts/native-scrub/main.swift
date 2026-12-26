// Run by scripts/check-native-scrub.mjs, beside the generated EventScrub.swift:
// builds the SDK's own event from each case, scrubs it, and writes both as the
// SDK writes an event.
import Foundation
import Sentry

typealias Fields = [String: Any]

func objects(_ value: Any?, _ key: String) -> [Fields]? { (value as? Fields)?[key] as? [Fields] }

func stacktrace(_ value: Any?) -> SentryStacktrace? {
  guard let input = value as? Fields else { return nil }
  let frames = (input["frames"] as? [Fields] ?? []).map { fields -> Frame in
    let frame = Frame()
    frame.function = fields["function"] as? String
    frame.fileName = fields["filename"] as? String
    frame.module = fields["module"] as? String
    frame.package = fields["package"] as? String
    frame.platform = fields["platform"] as? String
    frame.instructionAddress = fields["instruction_addr"] as? String
    frame.symbolAddress = fields["symbol_addr"] as? String
    frame.imageAddress = fields["image_addr"] as? String
    frame.lineNumber = fields["lineno"] as? NSNumber
    frame.columnNumber = fields["colno"] as? NSNumber
    frame.inApp = fields["in_app"] as? NSNumber
    frame.contextLine = fields["context_line"] as? String
    frame.preContext = fields["pre_context"] as? [String]
    frame.postContext = fields["post_context"] as? [String]
    frame.vars = fields["vars"] as? Fields
    return frame
  }
  return SentryStacktrace(frames: frames, registers: input["registers"] as? [String: String] ?? [:])
}

func mechanism(_ value: Any?) -> Mechanism? {
  guard let input = value as? Fields, let type = input["type"] as? String else { return nil }
  let mechanism = Mechanism(type: type)
  mechanism.handled = input["handled"] as? NSNumber
  mechanism.desc = input["description"] as? String
  mechanism.helpLink = input["help_link"] as? String
  mechanism.data = input["data"] as? Fields
  if let meta = input["meta"] as? Fields {
    mechanism.meta = MechanismContext()
    mechanism.meta?.signal = meta["signal"] as? Fields
    mechanism.meta?.machException = meta["mach_exception"] as? Fields
  }
  return mechanism
}

func event(_ input: Fields) -> Event {
  let levels: [String: SentryLevel] = ["fatal": .fatal, "error": .error, "warning": .warning, "info": .info, "debug": .debug]
  let event = Event()
  event.eventId = SentryId(uuidString: input["event_id"] as! String)
  event.timestamp = Date(timeIntervalSince1970: input["timestamp"] as! Double)
  if let platform = input["platform"] as? String { event.platform = platform }
  if let level = levels[input["level"] as? String ?? ""] { event.level = level }
  event.releaseName = input["release"] as? String
  event.dist = input["dist"] as? String
  event.environment = input["environment"] as? String
  event.serverName = input["server_name"] as? String
  event.sdk = input["sdk"] as? Fields
  event.extra = input["extra"] as? Fields
  event.tags = input["tags"] as? [String: String]
  event.context = input["contexts"] as? [String: Fields]
  if let message = input["message"] as? Fields { event.message = SentryMessage(formatted: message["formatted"] as? String ?? "") }
  if let user = input["user"] as? Fields {
    event.user = User(userId: user["id"] as? String ?? "")
    event.user?.email = user["email"] as? String
  }
  event.breadcrumbs = (input["breadcrumbs"] as? [Fields])?.map {
    let crumb = Breadcrumb()
    crumb.message = $0["message"] as? String
    return crumb
  }
  event.exceptions = objects(input["exception"], "values")?.map {
    let exception = Exception(value: $0["value"] as? String, type: $0["type"] as? String)
    exception.module = $0["module"] as? String
    exception.threadId = $0["thread_id"] as? NSNumber
    exception.mechanism = mechanism($0["mechanism"])
    exception.stacktrace = stacktrace($0["stacktrace"])
    return exception
  }
  event.threads = objects(input["threads"], "values")?.map {
    let thread = SentryThread(threadId: $0["id"] as? NSNumber)
    thread.name = $0["name"] as? String
    thread.crashed = $0["crashed"] as? NSNumber
    thread.current = $0["current"] as? NSNumber
    thread.isMain = $0["main"] as? NSNumber
    thread.stacktrace = stacktrace($0["stacktrace"])
    return thread
  }
  event.debugMeta = objects(input["debug_meta"], "images")?.map {
    let image = DebugMeta()
    image.type = $0["type"] as? String
    image.debugID = $0["debug_id"] as? String
    image.codeFile = $0["code_file"] as? String
    image.imageAddress = $0["image_addr"] as? String
    image.imageVmAddress = $0["image_vmaddr"] as? String
    image.imageSize = $0["image_size"] as? NSNumber
    return image
  }
  return event
}

/// What a damaged crash record can put into the SDK's objects: values of
/// another type than the property's.
let damaged: [(String, (Event) -> Void)] = [
  ("exceptions that are not", { $0.setValue(["text"], forKey: "exceptions") }),
  ("threads that are not", { $0.setValue([5], forKey: "threads") }),
  ("images that are not", { $0.setValue("text", forKey: "debugMeta") }),
  ("frames that are not", { $0.exceptions?.first?.stacktrace?.setValue(["text"], forKey: "frames") }),
  ("a name that is a number", { $0.exceptions?.first?.setValue(5, forKey: "type") }),
  ("tags with a number", { $0.setValue(["event.origin": 5], forKey: "tags") }),
  ("contexts that are text", { $0.setValue("text", forKey: "context") }),
  ("a release that is a number", { $0.setValue(5, forKey: "releaseName") }),
]

let whole = try JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))) as! Fields
var results: [Any] = (whole["events"] as! [Fields]).map { input -> Any in
  let made = event(input)
  let given = made.serialize()
  return ["given": given, "sent": EventScrub.scrub(made)?.serialize() ?? NSNull()] as Fields
}
let broken = damaged.map { name, damage -> Fields in
  let made = event(whole["base"] as! Fields)
  damage(made)
  return ["name": name, "sent": EventScrub.scrub(made)?.serialize() ?? NSNull()]
}
try JSONSerialization.data(withJSONObject: ["results": results, "damaged": broken])
  .write(to: URL(fileURLWithPath: CommandLine.arguments[2]))
