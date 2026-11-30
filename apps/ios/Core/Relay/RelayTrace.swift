import Foundation

/// How long the relay link takes on the phone (: 「正在更新…」 on opening a task, the time not measured on the
/// phone before). One line per event in `Library/Caches/relay-trace.log`, read off the phone with
/// `xcrun devicectl device copy from --domain-type appDataContainer`. Only times, node IDs, close reasons and request
/// paths with their numbers and query taken out: no keys, no bodies, no headers.
enum RelayTrace {
    /// About 256 KiB; past that the older half goes.
    static let limit = 256 * 1024
    private static let queue = DispatchQueue(label: "heya.relay.trace", qos: .utility)
    nonisolated(unsafe) private static var url: URL? = {
        guard ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] == nil else { return nil }
        return FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first?.appendingPathComponent("relay-trace.log")
    }()
    nonisolated(unsafe) private static var stamp: ISO8601DateFormatter = {
        let format = ISO8601DateFormatter()
        format.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return format
    }()

    /// Milliseconds since an earlier `now()`.
    static func now() -> UInt64 { DispatchTime.now().uptimeNanoseconds }
    static func ms(since start: UInt64) -> Int { Int((DispatchTime.now().uptimeNanoseconds &- start) / 1_000_000) }

    static func log(_ line: @autoclosure () -> String) {
        guard url != nil else { return }
        let text = line()
        let at = Date()
        queue.async {
            guard let url else { return }
            let row = Data("\(stamp.string(from: at)) \(text)\n".utf8)
            if let handle = try? FileHandle(forWritingTo: url) {
                defer { try? handle.close() }
                let size = (try? handle.seekToEnd()) ?? 0
                if size + UInt64(row.count) > UInt64(limit) {
                    try? handle.close()
                    trim(url)
                    if let again = try? FileHandle(forWritingTo: url) { _ = try? again.seekToEnd(); try? again.write(contentsOf: row); try? again.close() }
                    return
                }
                try? handle.write(contentsOf: row)
            } else {
                try? row.write(to: url, options: .atomic)
            }
        }
    }

    private static func trim(_ url: URL) {
        guard let data = try? Data(contentsOf: url) else { return }
        var tail = data.suffix(limit / 2)
        if let newline = tail.firstIndex(of: UInt8(ascii: "\n")) { tail = tail.suffix(from: tail.index(after: newline)) }
        try? Data(tail).write(to: url, options: .atomic)
    }

    /// The fixed words of heya's routes; any other segment (an ID, a slug, a file name, a plugin's own path) is `:x`
    /// and a number is `:n`, so nothing that names a task, a report or a file is kept.
    static let routeWords: Set<String> = [
        "api", "app", "tasks", "task", "events", "pending", "me", "seats", "status", "history", "highlights", "todos",
        "accounts", "plugins", "messages", "seen", "pin", "later", "move", "memo", "terminal", "live", "attachments",
        "images", "upload", "uploads", "search", "team", "ais", "research", "outputs", "home", "digest", "cloud",
        "presence", "reply", "replies", "interrupt", "stop", "close", "reopen", "suggest", "places", "fence", "feedback",
    ]

    /// `/api/tasks/729/seen?x=1` → `/api/tasks/:n/seen`; `/api/research/some-slug` → `/api/research/:x`.
    static func template(_ target: String) -> String {
        let path = target.split(separator: "?", maxSplits: 1).first.map(String.init) ?? target
        return path.split(separator: "/", omittingEmptySubsequences: false)
            .map { $0.isEmpty ? "" : $0.allSatisfy(\.isNumber) ? ":n" : routeWords.contains(String($0)) ? String($0) : ":x" }
            .joined(separator: "/")
    }
}
