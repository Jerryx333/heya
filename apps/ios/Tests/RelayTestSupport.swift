import CryptoKit
import Foundation
@testable import Heya

func hex(_ text: String) -> Data {
    var data = Data()
    var index = text.startIndex
    while index < text.endIndex {
        let next = text.index(index, offsetBy: 2)
        data.append(UInt8(text[index..<next], radix: 16)!)
        index = next
    }
    return data
}

func hexString(_ data: Data) -> String { data.map { String(format: "%02x", $0) }.joined() }

/// heya-relay `docs/testvectors.json`, the cross-language vectors (Go `e2e`, heya's TypeScript, this app).
enum RelayVectors {
    static let hostPrivate = "101112131415161718191a1b1c1d1e1f202122232425262728292a2b2c2d2e2f"
    static let hostPublic = "d89e3bad79437dbed9f843418304f460ff05c7fe81fe4a9577a804cb9367ff66"
    static let hostId = "GutExPD1wgwE4-X9a6juTQ"
    static let clientEphemeralPrivate = "404142434445464748494a4b4c4d4e4f505152535455565758595a5b5c5d5e5f"
    static let hostEphemeralPrivate = "707172737475767778797a7b7c7d7e7f808182838485868788898a8b8c8d8e8f"
    static let clientHello = "0179a631eede1bf9c98f12032cdeadd0e7a079398fc786b88cc846ec89af85a51a"
    static let hostHello = "0223b7bb8c91ae008711fb12846780bcdf1e065f821bdfec49f57e7c7dcd4c482382bbb60efa05aba908e58faaa99a2eaabefb34e8e38cb8f9d70e8a6b3a06a99b"
    static let c2hPlain = "10000000017b226d6574686f64223a22474554222c2270617468223a222f6170692f6d65222c2268656164657273223a5b5d7d"
    static let c2hCipher = "034dfc07f112cb157ef46e09844005a1083a57d23a1cdd2114d4688bc0e4eedbba0090993b37d50c52bd6f1a60e8c311fac2a0e3098956f5f20515c5e2ca3885104345cb"
    static let h2cPlain = "20000000017b22737461747573223a3230302c2268656164657273223a5b5b22436f6e74656e742d54797065222c226170706c69636174696f6e2f6a736f6e225d5d7d"
    static let h2cCipher = "037cb58cea53aa142e0d1a71bcd1dd28eb9af29e7ede339f9b612fad3f1c3a44549f9081e005e9409e526a2d570d19be87b12a10e870d50a464686b4b385a28d0be547a634c2cafe3311aafacb70c9c5e61183c8"

    static var hostKey: Curve25519.KeyAgreement.PrivateKey {
        try! Curve25519.KeyAgreement.PrivateKey(rawRepresentation: hex(hostPrivate))
    }
}

/// The transport the app uses (v2, the account's device key) to the vectors' host as `d_mac`, on one node.
func vectorsTransport(_ relay: FakeRelay, pingInterval: TimeInterval = RelayConnection.pingInterval) -> RelayTransport {
    let dialer = V2Dialer(order: NodeOrder(nodes: [CloudNode(id: "cn", api: "https://cn.test")!], region: "cn"), device: "d_phone",
                          key: Fixture.key(), host: "d_mac", hostKey: hex(RelayVectors.hostPublic), firstWait: 1, patientWait: 1)
    return RelayTransport(dialer: dialer, makeSocket: relay.factory, pingInterval: pingInterval)
}

/// The host's half of the handshake, as heya does it (Go `acceptHost`). Only tests need it.
enum FakeHostHandshake {
    static func accept(host: Curve25519.KeyAgreement.PrivateKey, hello: Data,
                       ephemeral: Curve25519.KeyAgreement.PrivateKey = .init()) throws -> (reply: Data, session: RelaySession) {
        let hello = Data(hello)
        guard hello.count == 33, hello.first == RelayCrypto.clientHello else { throw RelayError.handshake }
        let ePub = hello.subdata(in: 1..<33)
        let dh1 = try RelayCrypto.dh(host, ePub)
        let dh2 = try RelayCrypto.dh(ephemeral, ePub)
        let keys = RelayCrypto.derive(dh1: dh1, dh2: dh2, hostPub: host.publicKey.rawRepresentation, ePub: ePub,
                                      fPub: ephemeral.publicKey.rawRepresentation)
        let reply = Data([RelayCrypto.hostHello]) + ephemeral.publicKey.rawRepresentation
            + RelayCrypto.seal(RelayCrypto.confirm, key: keys.h2c, counter: 0)
        return (reply, RelaySession(sendKey: keys.h2c, recvKey: keys.c2h, sendCounter: 1, recvCounter: 0))
    }
}

/// One request as the fake host received it, after the tunnel.
struct TunnelledRequest {
    let stream: UInt32
    let method: String
    let path: String
    let headers: [[String]]
    let body: Data
    /// How many `0x11` frames the body came in.
    let chunks: Int

    func header(_ name: String) -> String? {
        headers.first { $0.count == 2 && $0[0].caseInsensitiveCompare(name) == .orderedSame }?[1]
    }

    /// As `RecordedRequest`, to check the device signature.
    var recorded: RecordedRequest {
        var request = URLRequest(url: URL(string: "http://heya.invalid" + path)!)
        request.httpMethod = method
        for pair in headers where pair.count == 2 { request.setValue(pair[1], forHTTPHeaderField: pair[0]) }
        return RecordedRequest(request: request, body: body.isEmpty ? nil : body)
    }
}

/// What the fake host answers: a head and body chunks, then the end; or a `0x23`; or a head and nothing more (the
/// test sends the rest with `FakeRelay.push`).
enum FakeHostAnswer {
    case response(status: Int, headers: [[String]], chunks: [Data])
    case error(String)
    case open(status: Int, headers: [[String]])

    static func json(_ text: String, status: Int = 200) -> FakeHostAnswer {
        .response(status: status, headers: [["Content-Type", "application/json"]], chunks: [Data(text.utf8)])
    }
}

/// A relay and the host behind it, in memory: hands out `FakeRelaySocket`s that answer the hello, run the host's
/// side of the handshake with the vectors' host key, and answer tunnelled requests with `handler`.
final class FakeRelay: @unchecked Sendable {
    private let lock = NSLock()
    private var handler: (TunnelledRequest) -> FakeHostAnswer
    private(set) var sockets: [FakeRelaySocket] = []
    private var helloLog: [[String: Any]] = []
    private var requestLog: [TunnelledRequest] = []
    private var cancelLog: [UInt32] = []
    /// Refuse every hello with this code (`host-offline`, `unauthorized`, …).
    var refusal: String?
    /// Refuse this many hellos with `host-offline` first, as while heya restarts.
    var offlineHellos = 0
    /// v2: the hosts `ready` lists (JSON array); by default the vectors' host as `d_mac`.
    var v2Hosts = "[{\"id\":\"d_mac\",\"name\":\"test-mac\",\"hostKey\":\"\(hex(RelayVectors.hostPublic).base64EncodedString())\",\"online\":true}]"
    /// v2: nodes (`FakeRelay.place`: host, or host:port) whose sockets never answer, as a node down or stalled.
    var silentHosts: Set<String> = []
    /// v2: refusals per node (`place`), before `refusal`.
    var refusals: [String: String] = [:]
    /// v2: the node ID each place stands for; otherwise the host's first label (cn.test → cn).
    var nodeIDs: [String: String] = [:]
    /// v2: nodes (`place`) that answer the hello this many seconds late, as a node far away.
    var slowHosts: [String: TimeInterval] = [:]
    /// v2: nodes (`place`) where the hello is answered but the host never answers the encrypted handshake.
    var stuckHandshakes: Set<String> = []

    fileprivate func stuck(_ url: URL) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return stuckHandshakes.contains(Self.place(url))
    }

    fileprivate func delay(_ url: URL) -> TimeInterval {
        lock.lock()
        defer { lock.unlock() }
        return slowHosts[Self.place(url)] ?? 0
    }

    static func place(_ url: URL) -> String { (url.host ?? "") + (url.port.map { ":\($0)" } ?? "") }

    fileprivate func nodeID(_ url: URL) -> String {
        lock.lock()
        defer { lock.unlock() }
        return nodeIDs[Self.place(url)] ?? String((url.host ?? "").split(separator: ".").first ?? "")
    }

    init(handler: @escaping (TunnelledRequest) -> FakeHostAnswer = { _ in .json("{}") }) {
        self.handler = handler
    }

    var factory: RelaySocketFactory {
        { [self] url in
            let socket = FakeRelaySocket(relay: self, url: url)
            lock.lock()
            sockets.append(socket)
            lock.unlock()
            return socket
        }
    }

    var dials: Int { lock.lock(); defer { lock.unlock() }; return sockets.count }
    var hellos: [[String: Any]] { lock.lock(); defer { lock.unlock() }; return helloLog }
    var requests: [TunnelledRequest] { lock.lock(); defer { lock.unlock() }; return requestLog }
    var cancels: [UInt32] { lock.lock(); defer { lock.unlock() }; return cancelLog }
    var current: FakeRelaySocket? { lock.lock(); defer { lock.unlock() }; return sockets.last }

    func setHandler(_ handler: @escaping (TunnelledRequest) -> FakeHostAnswer) {
        lock.lock()
        self.handler = handler
        lock.unlock()
    }

    fileprivate func hello(_ fields: [String: Any], host: String? = nil) -> String? {
        lock.lock()
        helloLog.append(fields)
        if offlineHellos > 0 {
            offlineHellos -= 1
            lock.unlock()
            return "host-offline"
        }
        let refusal = host.flatMap { refusals[$0] } ?? refusal
        lock.unlock()
        return refusal
    }

    fileprivate func silent(_ url: URL) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return silentHosts.contains(Self.place(url))
    }

    fileprivate var readyHosts: String {
        lock.lock()
        defer { lock.unlock() }
        return v2Hosts
    }

    /// v2 hellos: the URL host each came to, the challenge it answered.
    private(set) var challenges: [(host: String, node: String, n: String)] = []

    fileprivate func challenged(host: String, node: String, n: String) {
        lock.lock()
        challenges.append((host, node, n))
        lock.unlock()
    }

    fileprivate func answer(_ request: TunnelledRequest) -> FakeHostAnswer {
        lock.lock()
        requestLog.append(request)
        let handler = self.handler
        lock.unlock()
        return handler(request)
    }

    fileprivate func cancelled(_ stream: UInt32) {
        lock.lock()
        cancelLog.append(stream)
        lock.unlock()
    }
}

final class FakeRelaySocket: RelaySocket, @unchecked Sendable {
    let url: URL
    // Strong on purpose: MeProbe can cancel a stream after the test dropped its FakeRelay; unowned aborted the test host.
    private let relay: FakeRelay
    private let lock = NSLock()
    private var inbox: [RelaySocketMessage] = []
    private var waiting: [CheckedContinuation<RelaySocketMessage, Error>] = []
    private var closed = false
    private var session: RelaySession?
    private var pending: [UInt32: (method: String, path: String, headers: [[String]], body: Data, chunks: Int)] = [:]
    private(set) var pings = 0
    var failPings = false

    private var revoked = false
    private var silent = false

    fileprivate init(relay: FakeRelay, url: URL) {
        self.relay = relay
        self.url = url
        silent = relay.silent(url)
        if url.path == "/v2/client", !silent {
            let node = relay.nodeID(url)
            let n = "challenge-\(UUID().uuidString)"
            relay.challenged(host: FakeRelay.place(url), node: node, n: n)
            inbox.append(.text("{\"t\":\"challenge\",\"n\":\"\(n)\",\"node\":\"\(node)\"}"))
        }
    }

    var closedAsRevoked: Bool { lock.lock(); defer { lock.unlock() }; return revoked }

    /// The relay removes this device from the account: closes with 4003.
    func kick() {
        lock.lock()
        revoked = true
        lock.unlock()
        close()
    }

    var isClosed: Bool { lock.lock(); defer { lock.unlock() }; return closed }

    func send(_ message: RelaySocketMessage, completion: @escaping @Sendable (Error?) -> Void) {
        lock.lock()
        let gone = closed
        lock.unlock()
        if gone {
            completion(RelayError.closed)
            return
        }
        completion(nil)
        switch message {
        case let .text(text):
            if silent { return }
            let fields = (try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any]) ?? [:]
            if let code = relay.hello(fields, host: FakeRelay.place(url)) {
                deliver(.text("{\"t\":\"error\",\"code\":\"\(code)\",\"hosts\":[]}"))
                close()
            } else if fields["v"] as? Int == 2 {
                let ready = RelaySocketMessage.text("{\"t\":\"ready\",\"hosts\":\(relay.readyHosts)}")
                let late = relay.delay(url)
                if late > 0 {
                    DispatchQueue.global().asyncAfter(deadline: .now() + late) { [self] in deliver(ready) }
                } else {
                    deliver(ready)
                }
            } else {
                // Only v2 is left (v1 went with the old pairing).
                deliver(.text("{\"t\":\"error\",\"code\":\"invalid\"}"))
                close()
            }
        case let .data(data):
            if data.first == RelayCrypto.clientHello {
                if relay.stuck(url) { return }
                guard let accepted = try? FakeHostHandshake.accept(host: RelayVectors.hostKey, hello: data) else { return close() }
                lock.lock()
                session = accepted.session
                lock.unlock()
                deliver(.data(accepted.reply))
            } else {
                hostReceived(data)
            }
        }
    }

    private func hostReceived(_ payload: Data) {
        lock.lock()
        guard var session, let plain = try? session.open(payload), let frame = RelayFrame.parse(plain) else {
            lock.unlock()
            return close()
        }
        self.session = session
        var ready: TunnelledRequest?
        switch frame.kind {
        case RelayFrame.requestHead:
            let head = (try? JSONSerialization.jsonObject(with: frame.body) as? [String: Any]) ?? [:]
            pending[frame.stream] = (head["method"] as? String ?? "", head["path"] as? String ?? "",
                                     head["headers"] as? [[String]] ?? [], Data(), 0)
        case RelayFrame.requestData:
            pending[frame.stream]?.body.append(frame.body)
            pending[frame.stream]?.chunks += 1
        case RelayFrame.requestEnd:
            if let p = pending.removeValue(forKey: frame.stream) {
                ready = TunnelledRequest(stream: frame.stream, method: p.method, path: p.path, headers: p.headers, body: p.body, chunks: p.chunks)
            }
        case RelayFrame.cancel:
            lock.unlock()
            relay.cancelled(frame.stream)
            return
        default:
            break
        }
        lock.unlock()
        guard let request = ready else { return }
        // Answered off this call, as a real host would.
        DispatchQueue.global().async { [self] in
            switch relay.answer(request) {
            case let .response(status, headers, chunks):
                push(RelayFrame.responseHead, stream: request.stream, head(status, headers))
                for chunk in chunks { push(RelayFrame.responseData, stream: request.stream, chunk) }
                push(RelayFrame.responseEnd, stream: request.stream)
            case let .error(code):
                push(RelayFrame.responseError, stream: request.stream, Data("{\"error\":\"\(code)\"}".utf8))
            case let .open(status, headers):
                push(RelayFrame.responseHead, stream: request.stream, head(status, headers))
            }
        }
    }

    private func head(_ status: Int, _ headers: [[String]]) -> Data {
        try! JSONSerialization.data(withJSONObject: ["status": status, "headers": headers] as [String: Any])
    }

    /// The host sends one tunnel frame on `stream`.
    func push(_ kind: UInt8, stream: UInt32, _ body: Data = Data()) {
        lock.lock()
        guard var session, let sealed = try? session.seal(RelayFrame.make(kind, stream: stream, body)) else {
            lock.unlock()
            return
        }
        self.session = session
        lock.unlock()
        deliver(.data(sealed))
    }

    private func deliver(_ message: RelaySocketMessage) {
        lock.lock()
        if closed {
            lock.unlock()
            return
        }
        if waiting.isEmpty {
            inbox.append(message)
            lock.unlock()
        } else {
            let next = waiting.removeFirst()
            lock.unlock()
            next.resume(returning: message)
        }
    }

    func receive() async throws -> RelaySocketMessage {
        try await withCheckedThrowingContinuation { continuation in
            lock.lock()
            if !inbox.isEmpty {
                let message = inbox.removeFirst()
                lock.unlock()
                continuation.resume(returning: message)
            } else if closed {
                lock.unlock()
                continuation.resume(throwing: RelayError.closed)
            } else {
                waiting.append(continuation)
                lock.unlock()
            }
        }
    }

    func ping(timeout: TimeInterval) async throws {
        lock.lock()
        pings += 1
        let fail = failPings
        lock.unlock()
        if fail { throw RelayError.timedOut }
    }

    /// The relay (or the network) drops the connection.
    func close() {
        lock.lock()
        closed = true
        let woken = waiting
        waiting = []
        lock.unlock()
        for continuation in woken { continuation.resume(throwing: RelayError.closed) }
    }
}

/// An `APIClient` whose requests go through `transport`, for a made-up base address only it answers.
func relayClient(_ transport: RelayTransport, base: String, key: DeviceKey = Fixture.key(), checksAPIVersion: Bool = false) -> APIClient {
    let baseURL = URL(string: base)!
    RelayURLProtocol.register(transport, for: baseURL)
    let config = APIClient.configuration(idleTimeout: 5)
    config.protocolClasses = [RelayURLProtocol.self]
    let session = URLSession(configuration: config)
    return APIClient(baseURL: baseURL, signer: RequestSigner(key: key), deviceId: "dev-1", session: session, streamSession: session,
                     checksAPIVersion: checksAPIVersion)
}
