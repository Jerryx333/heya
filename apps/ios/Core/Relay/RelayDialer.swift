import CryptoKit
import Foundation

/// How `RelayTransport` opens a session: the first layer (who the phone says it is, and which host key the handshake
/// expects); the handshake and the tunnel after it are in `RelayConnection` (heya-relay `docs/protocol.md`). The v1
/// dialer (the old pairing's relay token) went with the old pairing; `V2Dialer` is the one, tests fake the socket.
protocol RelayDialer: Sendable {
    /// `reconnect`: a session worked before and dropped. `onRevoked` hears the relay end the session because this
    /// device was removed from the account.
    func dial(makeSocket: @escaping RelaySocketFactory, pingInterval: TimeInterval, reconnect: Bool,
              onRevoked: (@Sendable () -> Void)?) async throws -> RelayConnection
}

/// v2 (heya-relay cloud-account.md §2.2): `wss://<node>/v2/client`; the relay sends a challenge, the phone signs
/// `heya-relay-v2\n<node>\n<challenge>\nclient` with its device key and names the host; `ready` lists the account's
/// hosts with their keys. The handshake then expects `hostKey` (the one pinned, or the one being checked) and no
/// other: a relay listing another key for this host gets `.hostKeyChanged`, and nothing is sent.
///
/// Nodes: either can carry the session (heya keeps one to each), and the faster one does (: a phone set to mainland
/// China but in Jakarta went through the cn node, 350 ms each way, while intl was 25 ms). A dial races the nodes as
/// Happy Eyeballs does: the one `NodeOrder` puts first (the last that answered, else the region's) starts at once, each
/// next one `stagger` later; the first to finish the handshake carries the session, the others are cancelled and any
/// that still finish are closed. A node close by answers within the stagger, so a phone in China never touches Oracle.
/// A first dial races with `firstWait`, then once more with `patientWait` (China to Oracle sometimes stalls for over
/// ten seconds); a reconnect races patiently up to three times, `backoff` apart. `unauthorized` (a device signed in a
/// second ago, not copied to this node yet) and `host-offline` (heya's link to this node is down) leave it to the other
/// node; in the first race a node saying `host-offline` is asked again every `offlinePause` for up to `offlineWait`,
/// since heya restarting is offline for a second or so. `revoked` and `hostKeyChanged` end the dial at once.
struct V2Dialer: RelayDialer {
    let order: NodeOrder
    let device: String
    let key: DeviceKey
    let host: String
    let hostKey: Data
    var firstWait: TimeInterval = 4
    var patientWait: TimeInterval = 12
    var backoff: [TimeInterval] = [0.5, 1.5]
    /// How long the first node has to itself before the next one starts too.
    var stagger: TimeInterval = 0.25
    /// A node answering `host-offline` in the first race is asked again this often, for up to `offlineWait` (: a
    /// heya restart leaves it offline for about a second); a Mac that is really off still fails within seconds.
    var offlinePause: TimeInterval = 0.25
    var offlineWait: TimeInterval = 6
    var sleep: @Sendable (TimeInterval) async throws -> Void = { try await Task.sleep(nanoseconds: UInt64($0 * 1_000_000_000)) }

    static func challengeMessage(node: String, challenge: String, role: String = "client") -> Data {
        Data(("heya-relay-v2\n" + node + "\n" + challenge + "\n" + role).utf8)
    }

    /// How long each race waits for a node.
    func rounds(reconnect: Bool) -> [TimeInterval] {
        reconnect ? [patientWait, patientWait, patientWait] : [firstWait, patientWait]
    }

    func dial(makeSocket: @escaping RelaySocketFactory, pingInterval: TimeInterval, reconnect: Bool,
              onRevoked: (@Sendable () -> Void)?) async throws -> RelayConnection {
        var last: RelayError = .closed
        for (index, wait) in rounds(reconnect: reconnect).enumerated() {
            if index > 0, reconnect, index <= backoff.count { try await sleep(backoff[index - 1]) }
            try Task.checkCancellation()
            do {
                let (node, connection) = try await race(order.current(), wait: wait) { node in
                    let began = RelayTrace.now()
                    // heya restarting: this node has no link from it for a second or two. Asked again here, the
                    // node that hears heya back first carries the session, not the slowest node's refusal.
                    var offline = 0
                    var waited: TimeInterval = 0
                    while true {
                        let left = wait - Double(RelayTrace.ms(since: began)) / 1000
                        do {
                            let connection = try await RelayConnection.attempt(socket: makeSocket(node.clientEndpoint), timeout: max(left, 0.5), node: node.id,
                                                                               pingInterval: pingInterval, onRevoked: onRevoked) { socket in
                                try await hello(node: node, socket: socket)
                            }
                            RelayTrace.log("node \(node.id) round=\(index) ready offline=\(offline) ms=\(RelayTrace.ms(since: began))")
                            return connection
                        } catch RelayError.refused("host-offline") where index == 0 && waited + offlinePause < min(offlineWait, wait)
                                    && Double(RelayTrace.ms(since: began)) / 1000 + offlinePause < wait {
                            offline += 1
                            waited += offlinePause
                            try await sleep(offlinePause)
                        } catch {
                            RelayTrace.log("node \(node.id) round=\(index) \(error) offline=\(offline) ms=\(RelayTrace.ms(since: began))")
                            throw error
                        }
                    }
                }
                order.answered(node.id)
                return connection
            } catch let error as RelayError {
                switch error {
                case .revoked, .hostKeyChanged: throw error
                default: last = error
                }
            }
        }
        throw last
    }

    /// The first of `nodes` to connect, node `i` starting `i * stagger` in. Throws `revoked` or `hostKeyChanged` as
    /// soon as one says so, else the last node's error once all have failed; `.closed` when the dial is cancelled.
    private func race(_ nodes: [CloudNode], wait: TimeInterval,
                      attempt: @escaping @Sendable (CloudNode) async throws -> RelayConnection) async throws -> (CloudNode, RelayConnection) {
        let race = NodeRace(count: nodes.count)
        let stagger = stagger
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                race.start(continuation) {
                    nodes.enumerated().map { index, node in
                        Task {
                            if index > 0 {
                                do { try await Task.sleep(nanoseconds: UInt64(Double(index) * stagger * 1_000_000_000)) } catch {
                                    return race.failed(.closed)
                                }
                                if race.isDone { return race.failed(.closed) }
                            }
                            do {
                                race.won(node, try await attempt(node))
                            } catch {
                                race.failed(error as? RelayError ?? .closed)
                            }
                        }
                    }
                }
            }
        } onCancel: {
            race.cancel()
        }
    }

    private func hello(node: CloudNode, socket: RelaySocket) async throws -> (hostKey: Data, hosts: [RelayHostInfo]) {
        let challenge = try await RelayConnection.readReply(socket)
        guard challenge.t == "challenge", let n = challenge.n, !n.isEmpty else { throw RelayError.refused(challenge.code ?? "invalid") }
        // The node signs into the message: a hello is good for one node, once.
        let nodeID = challenge.node ?? node.id
        let sig = try key.signature(for: Self.challengeMessage(node: nodeID, challenge: n))
        try await RelayConnection.sendJSON(["t": "hello", "v": 2, "device": device, "sig": sig.base64EncodedString(), "host": host], on: socket)
        let reply = try await RelayConnection.readReply(socket)
        guard reply.t == "ready" else {
            if reply.code == "revoked" { throw RelayError.revoked }
            throw RelayError.refused(reply.code ?? "invalid")
        }
        let hosts = reply.hosts ?? []
        if let listed = hosts.first(where: { $0.id == host })?.hostKey, Data(base64Encoded: listed) != hostKey {
            throw RelayError.hostKeyChanged
        }
        return (hostKey, hosts)
    }
}

/// One race between nodes: resumed once, by the first connection or by the end of hope; a connection that finishes
/// after that is closed, so a slower node never keeps a second session open. Every decision (who won, a fatal refusal,
/// the last failure, a cancel) is taken under one lock together with the continuation it resumes (codex-sol).
private final class NodeRace: @unchecked Sendable {
    typealias Result = (CloudNode, RelayConnection)
    private let lock = NSLock()
    private var left: Int
    private var done = false
    /// Set when the race ended before `start` installed the continuation: what `start` resumes it with.
    private var early: RelayError?
    private var last: RelayError = .closed
    private var continuation: CheckedContinuation<Result, Error>?
    private var tasks: [Task<Void, Never>] = []

    init(count: Int) { left = count }

    var isDone: Bool { lock.lock(); defer { lock.unlock() }; return done }

    func start(_ continuation: CheckedContinuation<Result, Error>, tasks make: () -> [Task<Void, Never>]) {
        lock.lock()
        if done || left == 0 {
            // Cancelled before it began, or no nodes at all.
            done = true
            let error = early ?? .closed
            lock.unlock()
            continuation.resume(throwing: error)
            return
        }
        self.continuation = continuation
        lock.unlock()
        let started = make()
        lock.lock()
        let finished = done
        if !finished { tasks = started }
        lock.unlock()
        if finished { started.forEach { $0.cancel() } }
    }

    func won(_ node: CloudNode, _ connection: RelayConnection) {
        lock.lock()
        guard let (continuation, others) = end(nil) else {
            lock.unlock()
            Task { await connection.close() }
            return
        }
        lock.unlock()
        others.forEach { $0.cancel() }
        continuation.resume(returning: (node, connection))
    }

    func failed(_ error: RelayError) {
        lock.lock()
        guard !done else { return lock.unlock() }
        left -= 1
        let fatal = error == .revoked || error == .hostKeyChanged
        if error != .closed || last == .closed { last = error }
        guard fatal || left == 0 else { return lock.unlock() }
        let answer = fatal ? error : last
        let ended = end(answer)
        lock.unlock()
        guard let (continuation, others) = ended else { return }
        others.forEach { $0.cancel() }
        continuation.resume(throwing: answer)
    }

    func cancel() {
        lock.lock()
        let ended = end(.closed)
        lock.unlock()
        guard let (continuation, others) = ended else { return }
        others.forEach { $0.cancel() }
        continuation.resume(throwing: RelayError.closed)
    }

    /// Under `lock`: ends the race once. Nil when it had already ended, or when `start` has not installed the
    /// continuation yet (then `start` resumes it with `error`, or `.closed` for a winner it can no longer hand over).
    private func end(_ error: RelayError?) -> (CheckedContinuation<Result, Error>, [Task<Void, Never>])? {
        guard !done else { return nil }
        done = true
        guard let continuation else {
            early = error
            return nil
        }
        self.continuation = nil
        let others = tasks
        tasks = []
        return (continuation, others)
    }
}
