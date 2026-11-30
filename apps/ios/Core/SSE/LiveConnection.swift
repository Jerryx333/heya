import Foundation

/// Keeps `GET /api/events` open: connects, reads frames, and after any drop reconnects with `Last-Event-ID`.
/// A connection that had been live for a while and then ends is tried again at once: the server cut it (that
/// is how a revoke reaches the app, as a 403 on the next try) or the network blinked. Otherwise it waits 1, 2,
/// 4, 8, 16 and then 30 seconds between tries (longer if the server sends `Retry-After`); the wait resets once a
/// connection gets its `hello`.
@MainActor
final class LiveConnection {
    /// How long a connection must have been live for its end to be retried without waiting, so a server that
    /// closes every stream soon after `hello` still gets the back-off.
    static let steadyAfter: TimeInterval = 5

    enum State: Equatable {
        case idle
        case connecting
        /// Connected and `hello` received.
        case live
        case incompatible(APIIncompatibility)

        /// Waiting to reconnect; `error` is why the last try ended (nil when the server just closed).
        case waiting(until: Date, error: APIError?)

        var incompatibility: APIIncompatibility? {
            if case let .incompatible(reason) = self { return reason }
            return nil
        }
    }

    private(set) var state: State = .idle {
        didSet { if state != oldValue { onState?(state) } }
    }

    var onState: ((State) -> Void)?
    var onItem: ((SSEItem) -> Void)?
    /// Revoked or not confirmed: the connection stops for good.
    var onFatal: ((APIError) -> Void)?
    /// The ID to resume after (`Last-Event-ID`); nil on a first connection, which starts from now.
    var lastEventId: () -> Int64? = { nil }

    private let client: APIClient
    private let sleep: (TimeInterval) async throws -> Void
    private let now: () -> Date
    private var task: Task<Void, Never>?
    private var attempt = 0
    /// When the current connection got its `hello`.
    private var liveSince: Date?

    init(client: APIClient, sleep: @escaping (TimeInterval) async throws -> Void, now: @escaping () -> Date = Date.init) {
        self.client = client
        self.sleep = sleep
        self.now = now
    }

    var isRunning: Bool { task != nil }

    func start() {
        guard task == nil else { return }
        task = Task { [weak self] in await self?.run() }
    }

    func stop() {
        task?.cancel()
        task = nil
        state = client.versionGate?.refusal.map(State.incompatible) ?? .idle
    }

    /// Drops any wait (or connection) and connects right away, e.g. when the app comes back to the foreground.
    func reconnectNow() {
        stop()
        attempt = 0
        start()
    }

    private func run() async {
        while !Task.isCancelled {
            state = client.versionGate?.refusal.map(State.incompatible) ?? .connecting
            liveSince = nil
            var failure: APIError?
            do {
                let bytes = try await client.openEvents(lastEventId: lastEventId()) {
                    if !Task.isCancelled { self.state = .connecting }
                }
                try await SSEReader.read(bytes) { [weak self] item in
                    // A stopped connection may still have parsed items in hand; they are stale.
                    guard !Task.isCancelled else { return }
                    self?.handle(item)
                }
            } catch let error as APIError {
                if Task.isCancelled { return }
                if error.isRevoked || error.isPending {
                    task = nil
                    state = .idle
                    onFatal?(error)
                    return
                }
                failure = error
            } catch {
                if Task.isCancelled { return }
                failure = (error as? URLError).map { APIError.transport($0.code) } ?? .transport(.unknown)
            }
            if Task.isCancelled { return }
            if let since = liveSince, now().timeIntervalSince(since) >= Self.steadyAfter { continue }
            let delay = max(failure?.retryAfter ?? 0, Backoff.delay(attempt: attempt))
            attempt += 1
            state = client.versionGate?.refusal.map(State.incompatible)
                ?? .waiting(until: now().addingTimeInterval(delay), error: failure)
            do {
                try await sleep(delay)
            } catch {
                return
            }
        }
    }

    private func handle(_ item: SSEItem) {
        if case let .frame(frame) = item, frame.event == "hello" {
            attempt = 0
            liveSince = now()
            state = .live
        }
        onItem?(item)
    }
}
