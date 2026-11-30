import Foundation

/// One WebSocket message.
enum RelaySocketMessage: Equatable, Sendable {
    case text(String)
    case data(Data)
}

/// The WebSocket under a relay connection: `URLSessionWebSocketTask` in the app, a fake relay in tests.
protocol RelaySocket: AnyObject, Sendable {
    /// Queues one message; messages go out in the order of these calls. `completion` reports whether it was written.
    func send(_ message: RelaySocketMessage, completion: @escaping @Sendable (Error?) -> Void)
    func receive() async throws -> RelaySocketMessage
    /// A WebSocket ping; throws when no pong comes back within `timeout`.
    func ping(timeout: TimeInterval) async throws
    func close()
    /// The relay closed it because this device was removed from the account (v2: close code 4003, reason `revoked`).
    var closedAsRevoked: Bool { get }
}

extension RelaySocket {
    var closedAsRevoked: Bool { false }
}

typealias RelaySocketFactory = @Sendable (URL) -> RelaySocket

/// `URLSessionWebSocketTask` as a `RelaySocket`.
final class URLSessionRelaySocket: RelaySocket, @unchecked Sendable {
    /// One session for every relay socket; its own (no custom protocols, no cookies or cache).
    static let session: URLSession = {
        let config = URLSessionConfiguration.default
        config.urlCache = nil
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.waitsForConnectivity = false
        config.timeoutIntervalForRequest = 30
        return URLSession(configuration: config)
    }()

    static let factory: RelaySocketFactory = { URLSessionRelaySocket(url: $0) }

    private let task: URLSessionWebSocketTask

    init(url: URL, session: URLSession = URLSessionRelaySocket.session) {
        task = session.webSocketTask(with: url)
        // The relay allows 1 MiB frames; ours are at most 64 KiB of content plus framing.
        task.maximumMessageSize = (1 << 20) + 64
        task.resume()
    }

    func send(_ message: RelaySocketMessage, completion: @escaping @Sendable (Error?) -> Void) {
        let out: URLSessionWebSocketTask.Message
        switch message {
        case let .text(text): out = .string(text)
        case let .data(data): out = .data(data)
        }
        task.send(out, completionHandler: completion)
    }

    func receive() async throws -> RelaySocketMessage {
        switch try await task.receive() {
        case let .string(text): return .text(text)
        case let .data(data): return .data(data)
        @unknown default: throw RelayError.closed
        }
    }

    func ping(timeout: TimeInterval) async throws {
        let once = Once()
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            task.sendPing { error in
                once.run { error.map { continuation.resume(throwing: $0) } ?? continuation.resume() }
            }
            DispatchQueue.global().asyncAfter(deadline: .now() + timeout) {
                once.run { continuation.resume(throwing: RelayError.timedOut) }
            }
        }
    }

    func close() {
        task.cancel(with: .normalClosure, reason: nil)
    }

    var closedAsRevoked: Bool {
        // 4003 is not one of CloseCode's cases, so the reason the relay sends with it is read too.
        task.closeCode.rawValue == 4003 || task.closeReason.map { String(decoding: $0, as: UTF8.self) } == "revoked"
    }
}

/// Runs the first block given to it, once.
final class Once: @unchecked Sendable {
    private let lock = NSLock()
    private var done = false

    func run(_ body: () -> Void) {
        lock.lock()
        let first = !done
        done = true
        lock.unlock()
        if first { body() }
    }
}
