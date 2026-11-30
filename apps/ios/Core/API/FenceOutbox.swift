import Foundation

/// One crossing of the home or office circle, as `POST /api/presence` takes it: no coordinates.
struct FenceCrossing: Codable, Equatable {
    let kind: String   // "home" | "office"
    let event: String  // "enter" | "exit"
    let at: Int64      // milliseconds since 1970
}

/// The crossings iOS told the app about and heya has not taken yet. iOS may wake the app for a crossing with
/// no network or no time to send it, so each is kept on disk until heya answers, and sent again with the next request
/// round (app start, back to the foreground, the next crossing). heya keeps the latest of each circle, so sending an
/// older one late changes nothing; one heya refuses (400) is dropped. At most 20 are kept, the newest.
enum FenceOutbox {
    nonisolated(unsafe) static var defaults: UserDefaults = .standard
    static let key = "heya.fence.outbox"
    private static let lock = NSLock()
    /// The round under way: a second caller waits on it instead of starting another.
    nonisolated(unsafe) private static var current: Task<Void, Never>?

    static func add(_ crossing: FenceCrossing) {
        lock.withLock {
            var list = load()
            list.append(crossing)
            save(Array(list.suffix(20)))
        }
    }

    static var pending: [FenceCrossing] { lock.withLock { load() } }

    /// Sends what is kept, oldest first; stops at the first that does not get through and keeps it for next time.
    /// Nil when nothing is kept; the round already under way when there is one.
    @discardableResult
    static func flush(using client: APIClient) -> Task<Void, Never>? {
        lock.withLock { () -> Task<Void, Never>? in
            if let current { return current }
            guard !load().isEmpty else { return nil }
            let task = Task.detached(priority: .utility) { await run(client) }
            current = task
            return task
        }
    }

    private static func run(_ client: APIClient) async {
        defer { lock.withLock { current = nil } }
        while let next = lock.withLock({ load().first }), !Task.isCancelled {
            do {
                try await client.reportPresence(next)
            } catch APIError.http(status: 400, _, _) {
                // Refused as invalid (too old, say): sending it again would not help.
            } catch {
                return
            }
            lock.withLock { save(load().filter { $0 != next }) }
        }
    }

    /// Stops the round under way (its background time is up); what was not sent stays.
    static func cancel() { lock.withLock { current?.cancel() } }

    private static func load() -> [FenceCrossing] {
        defaults.data(forKey: key).flatMap { try? JSONDecoder().decode([FenceCrossing].self, from: $0) } ?? []
    }
    private static func save(_ list: [FenceCrossing]) {
        if list.isEmpty { defaults.removeObject(forKey: key) } else { defaults.set(try? JSONEncoder().encode(list), forKey: key) }
    }
}
