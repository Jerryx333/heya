import CryptoKit
import Foundation

/// The HTTP tunnel inside the encrypted session (heya-relay `docs/protocol.md`「第三层」): each plaintext frame is
/// `type (1 byte) ‖ stream ID (4 bytes, big-endian) ‖ content`.
enum RelayFrame {
    static let requestHead: UInt8 = 0x10
    static let requestData: UInt8 = 0x11
    static let requestEnd: UInt8 = 0x12
    static let cancel: UInt8 = 0x13
    static let responseHead: UInt8 = 0x20
    static let responseData: UInt8 = 0x21
    static let responseEnd: UInt8 = 0x22
    static let responseError: UInt8 = 0x23

    static let maxChunk = 64 * 1024
    /// The host refuses request bodies past 32 MiB.
    static let maxBody = 32 * 1024 * 1024

    static func make(_ kind: UInt8, stream: UInt32, _ body: Data = Data()) -> Data {
        var out = Data([kind])
        withUnsafeBytes(of: stream.bigEndian) { out.append(contentsOf: $0) }
        out.append(body)
        return out
    }

    /// `(type, stream, content)`, or nil for a frame shorter than its header.
    static func parse(_ frame: Data) -> (kind: UInt8, stream: UInt32, body: Data)? {
        let frame = Data(frame)
        guard frame.count >= 5 else { return nil }
        let stream = frame.subdata(in: 1..<5).reduce(UInt32(0)) { $0 << 8 | UInt32($1) }
        return (frame[0], stream, frame.subdata(in: 5..<frame.count))
    }

    /// `{"method":"GET","path":"/api/me","headers":[["X-Heya-Device","…"],…]}`
    static func requestHead(method: String, path: String, headers: [(String, String)]) -> Data {
        struct Head: Encodable {
            let method: String
            let path: String
            let headers: [[String]]
        }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.withoutEscapingSlashes]
        return (try? encoder.encode(Head(method: method, path: path, headers: headers.map { [$0.0, $0.1] }))) ?? Data()
    }
}

/// One header line of a tunnelled response.
struct RelayHeader: Equatable, Sendable {
    let name: String
    let value: String
}

/// What happens on one stream, in order: a head, body chunks, then an end or a failure.
enum RelayStreamEvent: Equatable, Sendable {
    case head(status: Int, headers: [RelayHeader])
    case data(Data)
    case end
    case failure(RelayError)
}

/// A host on the account, as the relay lists it.
struct RelayHostInfo: Decodable, Equatable, Sendable {
    let id: String
    let name: String?
    /// v2: the host's X25519 public key, standard base64.
    var hostKey: String? = nil
    var online: Bool? = nil
}

/// A boolean behind a lock, readable from anywhere.
final class LockedFlag: @unchecked Sendable {
    private let lock = NSLock()
    private var value = false

    var isSet: Bool { lock.lock(); defer { lock.unlock() }; return value }
    func set() { lock.lock(); value = true; lock.unlock() }
    /// Returns whether it was set, and clears it.
    func take() -> Bool { lock.lock(); defer { lock.unlock() }; let was = value; value = false; return was }
}

/// One encrypted session to the host through the relay: dials `<relay>/v1/client`, says hello, runs the
/// handshake, then multiplexes tunnelled requests (stream IDs from 1 up, never reused) until the WebSocket ends.
/// Pings every 25 seconds; a ping without a pong in 20 seconds ends the session.
actor RelayConnection {
    typealias Events = @Sendable (RelayStreamEvent) -> Void

    static let pingInterval: TimeInterval = 25
    static let pingTimeout: TimeInterval = 20
    static let dialTimeout: TimeInterval = 15

    private let socket: RelaySocket
    private var session: RelaySession
    private var streams: [UInt32: Events] = [:]
    /// Streams whose request frames are not all written yet.
    private var waiters: [UInt32: CheckedContinuation<Void, Error>] = [:]
    private var next: UInt32 = 0
    private let closedFlag = LockedFlag()
    private var pingTask: Task<Void, Never>?
    /// For `RelayTrace`: when the session began and when the relay last sent anything.
    private let born = RelayTrace.now()
    private var heard = RelayTrace.now()
    /// For `RelayTrace`: the node carrying it, fixed before the session runs.
    nonisolated let node: String
    let hosts: [RelayHostInfo]
    /// Set once, before the session runs.
    nonisolated(unsafe) fileprivate(set) var onRevoked: (@Sendable () -> Void)?

    nonisolated var isClosed: Bool { closedFlag.isSet }

    private init(socket: RelaySocket, session: RelaySession, hosts: [RelayHostInfo], node: String) {
        self.node = node
        self.socket = socket
        self.session = session
        self.hosts = hosts
    }

    // MARK: Dialing

    /// One try on one socket: the first layer (`hello`, which says which host key to expect), then the handshake
    /// with that key, all within `timeout`. The socket is closed when it fails. `onRevoked` hears the relay end the
    /// session because this device was removed from the account (v2, close code 4003).
    static func attempt(socket: RelaySocket, timeout: TimeInterval, node: String = "?", ephemeral: Curve25519.KeyAgreement.PrivateKey? = nil,
                        pingInterval: TimeInterval = pingInterval, onRevoked: (@Sendable () -> Void)? = nil,
                        hello: (RelaySocket) async throws -> (hostKey: Data, hosts: [RelayHostInfo])) async throws -> RelayConnection {
        let fired = LockedFlag()
        let timer = Task {
            try await Task.sleep(nanoseconds: UInt64(timeout * 1_000_000_000))
            fired.set()
            socket.close()
        }
        defer { timer.cancel() }
        do {
            // Whoever gave up on this dial (signing out, cancelling the check, another node winning the race) closes
            // its socket now, in the hello or in the handshake after it.
            let connection = try await withTaskCancellationHandler {
                let (hostKey, hosts) = try await hello(socket)
                try Task.checkCancellation()
                let handshake = try RelayClientHandshake(hostPublicKey: hostKey, ephemeral: ephemeral ?? .init())
                try await send(.data(handshake.hello), on: socket)
                guard case let .data(hostHello) = try await socket.receive() else { throw RelayError.handshake }
                let session = try handshake.finish(hostHello)
                try Task.checkCancellation()
                return RelayConnection(socket: socket, session: session, hosts: hosts, node: node)
            } onCancel: {
                socket.close()
            }
            connection.onRevoked = onRevoked
            await connection.run(pingInterval: pingInterval)
            return connection
        } catch {
            socket.close()
            if fired.isSet { throw RelayError.timedOut }
            if Task.isCancelled { throw RelayError.closed }
            if error is RelayError { throw error }
            throw RelayError.closed
        }
    }

    /// The relay's text answer to a hello: `ready`, `challenge` (v2) or an error with its code.
    struct Reply: Decodable {
        let t: String
        let code: String?
        let hosts: [RelayHostInfo]?
        /// v2 `challenge`: the nonce to sign and the node's ID.
        let n: String?
        let node: String?
    }

    static func readReply(_ socket: RelaySocket) async throws -> Reply {
        guard case let .text(answer) = try await socket.receive(),
              let reply = try? JSONDecoder().decode(Reply.self, from: Data(answer.utf8)) else {
            throw RelayError.refused("invalid")
        }
        return reply
    }

    static func sendJSON(_ object: [String: Any], on socket: RelaySocket) async throws {
        let text = String(decoding: try JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]), as: UTF8.self)
        try await send(.text(text), on: socket)
    }

    private static func send(_ message: RelaySocketMessage, on socket: RelaySocket) async throws {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            socket.send(message) { error in
                if error != nil { continuation.resume(throwing: RelayError.closed) } else { continuation.resume() }
            }
        }
    }

    private func run(pingInterval: TimeInterval) {
        Task { await self.readLoop() }
        pingTask = Task { [weak self, socket] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: UInt64(pingInterval * 1_000_000_000))
                guard !Task.isCancelled, let self, !self.isClosed else { return }
                let sent = RelayTrace.now()
                do {
                    try await socket.ping(timeout: Self.pingTimeout)
                } catch {
                    await self.shutdown("ping-failed after \(RelayTrace.ms(since: sent))ms")
                    return
                }
                let took = RelayTrace.ms(since: sent)
                if took >= 1000 { RelayTrace.log("pong node=\(self.node) ms=\(took)") }
            }
        }
    }

    // MARK: Streams

    /// Sends one request on a new stream: head, body in 64 KiB chunks, end. Returns the stream ID once all of it
    /// is written; `events` then gets the response. Throws `.closed` when the session was already gone or the
    /// frames could not be written, in which case the host has not got a complete request and it can be sent
    /// again on a new session.
    func open(method: String, path: String, headers: [(String, String)], body: Data, events: @escaping Events) async throws -> UInt32 {
        guard !isClosed else { throw RelayError.closed }
        next += 1
        let id = next
        var frames = [RelayFrame.make(RelayFrame.requestHead, stream: id, RelayFrame.requestHead(method: method, path: path, headers: headers))]
        var offset = body.startIndex
        while offset < body.endIndex {
            let end = body.index(offset, offsetBy: RelayFrame.maxChunk, limitedBy: body.endIndex) ?? body.endIndex
            frames.append(RelayFrame.make(RelayFrame.requestData, stream: id, body.subdata(in: offset..<end)))
            offset = end
        }
        frames.append(RelayFrame.make(RelayFrame.requestEnd, stream: id))
        var sealed: [Data] = []
        for frame in frames { sealed.append(try session.seal(frame)) }
        streams[id] = events
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            waiters[id] = continuation
            // Sealed and queued without a suspension in between, so the counters go out in order.
            for (index, payload) in sealed.enumerated() {
                let last = index == sealed.count - 1
                socket.send(.data(payload)) { error in
                    Task { await self.written(id, last: last, failed: error != nil) }
                }
            }
        }
        return id
    }

    private func written(_ id: UInt32, last: Bool, failed: Bool) {
        if failed {
            if let waiter = waiters.removeValue(forKey: id) {
                streams[id] = nil
                waiter.resume(throwing: RelayError.closed)
            }
            shutdown("write-failed")
        } else if last, let waiter = waiters.removeValue(forKey: id) {
            waiter.resume()
        }
    }

    /// The client is done with a stream before its end: the host stops it and sends nothing more.
    func cancel(_ id: UInt32) {
        guard streams.removeValue(forKey: id) != nil, !isClosed, let payload = try? session.seal(RelayFrame.make(RelayFrame.cancel, stream: id)) else {
            return
        }
        socket.send(.data(payload)) { _ in }
    }

    /// Ends the session: every open stream fails with `.closed`.
    func close(_ reason: String = "closed") {
        shutdown(reason)
    }

    private func shutdown(_ reason: String) {
        guard !closedFlag.isSet else { return }
        closedFlag.set()
        RelayTrace.log("close node=\(node) why=\(reason) age=\(RelayTrace.ms(since: born) / 1000)s silent=\(RelayTrace.ms(since: heard))ms open=\(streams.count)")
        pingTask?.cancel()
        socket.close()
        let pending = waiters
        waiters = [:]
        for (id, waiter) in pending {
            streams[id] = nil
            waiter.resume(throwing: RelayError.closed)
        }
        let open = streams
        streams = [:]
        for (_, events) in open { events(.failure(.closed)) }
    }

    // MARK: Reading

    private struct ResponseHead: Decodable {
        let status: Int
        let headers: [[String]]?
        let error: String?
    }

    private func readLoop() async {
        while !isClosed {
            let message: RelaySocketMessage
            do {
                message = try await socket.receive()
            } catch {
                if socket.closedAsRevoked { onRevoked?() }
                shutdown("read-failed")
                return
            }
            heard = RelayTrace.now()
            // Text frames after the handshake are the relay's own; none is defined for clients yet.
            guard case let .data(payload) = message else { continue }
            guard let plain = try? session.open(payload), let frame = RelayFrame.parse(plain) else {
                shutdown("bad-frame")
                return
            }
            deliver(frame.kind, stream: frame.stream, body: frame.body)
        }
    }

    private func deliver(_ kind: UInt8, stream id: UInt32, body: Data) {
        guard let events = streams[id] else { return }
        switch kind {
        case RelayFrame.responseHead:
            guard let head = try? JSONDecoder().decode(ResponseHead.self, from: body), (100...999).contains(head.status) else {
                cancel(id)
                events(.failure(.host("invalid")))
                return
            }
            let headers = (head.headers ?? []).compactMap { $0.count == 2 ? RelayHeader(name: $0[0], value: $0[1]) : nil }
            events(.head(status: head.status, headers: headers))
        case RelayFrame.responseData:
            events(.data(body))
        case RelayFrame.responseEnd:
            streams[id] = nil
            events(.end)
        case RelayFrame.responseError:
            streams[id] = nil
            let code = (try? JSONDecoder().decode(ResponseHead.self, from: body))?.error
            let fallback = (try? JSONSerialization.jsonObject(with: body) as? [String: Any])?["error"] as? String
            events(.failure(.host(code ?? fallback ?? "upstream")))
        default:
            break
        }
    }
}

/// Dials lazily and dials again after the session drops (the host went away, the phone changed networks, a
/// standby Mac took over): a request that finds the session gone tries once more on a new one.
actor RelayTransport {
    /// How a session is opened (the cloud account's device key, `V2Dialer`).
    let dialer: RelayDialer
    private let makeSocket: RelaySocketFactory
    private let pingInterval: TimeInterval
    private var connection: RelayConnection?
    private var dialing: Task<RelayConnection, Error>?
    private let stale = LockedFlag()
    /// A session worked before: the next dial is a reconnect, patient with the node that worked.
    private var hadSession = false
    private var isShut = false
    /// Why the last dial failed (`host-offline`, `unauthorized`, …), nil once one works. For settings.
    private(set) var lastError: RelayError?
    /// Hears `.revoked` and `.hostKeyChanged`, from a dial or from a session the relay ended (v2 only).
    private let onRefusal: (@Sendable (RelayError) -> Void)?

    init(dialer: RelayDialer, makeSocket: @escaping RelaySocketFactory = URLSessionRelaySocket.factory,
         pingInterval: TimeInterval = RelayConnection.pingInterval, onRefusal: (@Sendable (RelayError) -> Void)? = nil) {
        self.dialer = dialer
        self.makeSocket = makeSocket
        self.pingInterval = pingInterval
        self.onRefusal = onRefusal
    }

    /// The session may be dead without having noticed (the app was suspended): the next request starts a new one.
    nonisolated func markStale() { stale.set() }

    /// Sends a request; see `RelayConnection.open`. Returns the session and the stream it went on.
    func start(method: String, path: String, headers: [(String, String)], body: Data,
               events: @escaping RelayConnection.Events) async throws -> (RelayConnection, UInt32) {
        var attempt = 0
        while true {
            let connection = try await current()
            if attempt > 0 { RelayTrace.log("resend \(RelayTrace.template(path)) on node=\(connection.node)") }
            do {
                let id = try await connection.open(method: method, path: path, headers: headers, body: body, events: events)
                return (connection, id)
            } catch RelayError.closed where attempt == 0 {
                attempt += 1
            }
        }
    }

    /// Closes the session; the next request dials again.
    func drop() async {
        let old = connection
        connection = nil
        await old?.close("dropped")
    }

    /// Closes the session and ends a dial still under way; nothing goes out on this transport afterwards
    /// (signing out, leaving a Mac: the dial holds the device key).
    func shutDown() async {
        isShut = true
        dialing?.cancel()
        dialing = nil
        await drop()
    }

    private func current() async throws -> RelayConnection {
        if stale.take(), let old = connection {
            connection = nil
            await old.close("stale")
        }
        if isShut { throw RelayError.closed }
        if let connection, !connection.isClosed { return connection }
        if let dialing { return try await dialing.value }
        let reconnect = hadSession
        let began = RelayTrace.now()
        let task = Task { [dialer, makeSocket, pingInterval, onRefusal] in
            try await dialer.dial(makeSocket: makeSocket, pingInterval: pingInterval, reconnect: reconnect,
                                  onRevoked: onRefusal.map { hear in { hear(.revoked) } })
        }
        dialing = task
        defer { dialing = nil }
        do {
            let fresh = try await task.value
            if isShut {
                await fresh.close()
                throw RelayError.closed
            }
            connection = fresh
            hadSession = true
            lastError = nil
            RelayTrace.log("dial ok node=\(fresh.node) reconnect=\(reconnect) ms=\(RelayTrace.ms(since: began))")
            return fresh
        } catch let error as RelayError {
            RelayTrace.log("dial failed \(error) reconnect=\(reconnect) ms=\(RelayTrace.ms(since: began))")
            lastError = error
            if !isShut, error == .revoked || error == .hostKeyChanged { onRefusal?(error) }
            throw error
        }
    }
}
