import CryptoKit
import Foundation
import XCTest
@testable import Heya

/// A fixed P-256 test key made with OpenSSL (`openssl ecparam -name prime256v1 -genkey`), so the expected
/// public key, fingerprint and a signature over a known string all come from outside CryptoKit.
/// It protects nothing; tests assert it never shows up in requests.
enum Fixture {
    static let privateKeyRaw = Data(base64Encoded: "w2tauaDbPyH5V+fmyF6oBYhBL6XgMlmJw5FX2BtngzQ=")!
    static let publicKeyBase64 = "BBUF6SBUMjW4r4f6iVfWYFng8sOe9fy00ASoaTLZWU8Uzhd85N7rXfbkbvXFZvsFEjWgq7dEwXGinl2yl+DC/VQ="
    /// SHA-256 of the 65-byte key, first 10 bytes, computed with Python's hashlib.
    static let fingerprint = "AF89-2B31-9BBC-6779-D291"
    /// `openssl dgst -sha256 -sign` over `opensslSigningString`.
    static let opensslSignature = "MEUCIQDghYLlUDZK2SSTrFBes1SoEFAehXRX0KF50/5I762vLAIgY8l/jEY2T33p8CQf3jh7e4AozxpvfqwQNyBh8s1w9V8="
    static let opensslSigningString = "heya-app-v1\nGET\n/api/history?before=120&limit=50\n1792690000000\nAbCdEfGhIjKlMnOpQrStUv\ne3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"

    static func key() -> SoftwareDeviceKey {
        try! SoftwareDeviceKey(rawRepresentation: privateKeyRaw)
    }

    static func publicKey(_ x963: Data) throws -> P256.Signing.PublicKey {
        try P256.Signing.PublicKey(x963Representation: x963)
    }

    /// `heyaapp:1:<base64url(JSON)>`
    static func pairingString(url: String = "http://127.0.0.1:8790", code: String = "c29tZS1vbmUtdGltZS1jb2RlLTI0Ynl0ZXM",
                              exp: Date, extra: String = "") -> String {
        let millis = Int64(exp.timeIntervalSince1970 * 1000)
        let json = "{\"url\":\"\(url)\",\"code\":\"\(code)\",\"exp\":\(millis)\(extra)}"
        return "heyaapp:1:" + Base64URL.encode(Data(json.utf8))
    }
}

/// A request as the stub saw it.
struct RecordedRequest {
    let request: URLRequest
    let body: Data?

    var method: String { request.httpMethod ?? "GET" }
    /// The request target as on the request line: percent-encoded path plus query.
    var target: String {
        guard let url = request.url, let parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return "" }
        return parts.percentEncodedPath + (parts.percentEncodedQuery.map { "?" + $0 } ?? "")
    }

    func header(_ name: String) -> String? { request.value(forHTTPHeaderField: name) }

    var json: [String: Any]? {
        body.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
    }

    /// Rebuilds the signing string from the headers and checks the signature with `publicKey`.
    func signatureValid(publicKey x963: Data) -> Bool {
        guard let timestamp = header(HeyaSignature.Header.timestamp), let nonce = header(HeyaSignature.Header.nonce),
              let signature = header(HeyaSignature.Header.signature).flatMap({ Data(base64Encoded: $0) }),
              let key = try? P256.Signing.PublicKey(x963Representation: x963),
              let ecdsa = try? P256.Signing.ECDSASignature(derRepresentation: signature) else {
            return false
        }
        let text = HeyaSignature.signingString(method: method, path: target, timestamp: timestamp, nonce: nonce,
                                              bodySHA256: HeyaSignature.bodySHA256(body))
        return key.isValidSignature(ecdsa, for: Data(text.utf8))
    }
}

struct StubResponse {
    var status = 200
    var headers: [String: String] = ["Content-Type": "application/json"]
    /// Delivered one `didLoad` at a time.
    var chunks: [Data] = []
    /// Fails before any response (offline, refused…).
    var transportError: URLError?
    /// Answer only after this long (a stream that stays quiet, a slow daemon).
    var delay: TimeInterval?

    static func json(_ text: String, status: Int = 200, headers: [String: String] = [:]) -> StubResponse {
        var all = ["Content-Type": "application/json"]
        all.merge(headers) { $1 }
        return StubResponse(status: status, headers: all, chunks: [Data(text.utf8)])
    }

    static func error(_ status: Int, _ code: String, headers: [String: String] = [:]) -> StubResponse {
        json("{\"error\":\"\(code)\"}", status: status, headers: headers)
    }

    static func sse(_ chunks: [String]) -> StubResponse {
        StubResponse(status: 200, headers: ["Content-Type": "text/event-stream", "Cache-Control": "no-cache"],
                     chunks: chunks.map { Data($0.utf8) })
    }

    static func offline() -> StubResponse {
        StubResponse(transportError: URLError(.notConnectedToInternet))
    }

    /// A request that gets no answer within any test's lifetime.
    static func silent() -> StubResponse {
        var response = StubResponse.sse([])
        response.delay = 600
        return response
    }

    func delayed(_ seconds: TimeInterval) -> StubResponse {
        var copy = self
        copy.delay = seconds
        return copy
    }
}

/// A fake daemon behind `URLProtocol`: no sockets. Each instance answers for its own made-up port, so a
/// stray request from an earlier test cannot reach a later test's handler.
final class StubServer {
    let baseURL: URL
    let session: URLSession
    private let lock = NSLock()
    private var recorded: [RecordedRequest] = []
    private var handler: (RecordedRequest) -> StubResponse

    private static let registryLock = NSLock()
    private static var registry: [Int: StubServer] = [:]
    private static var nextPort = 20000

    init(handler: @escaping (RecordedRequest) -> StubResponse = { _ in .error(404, "not-found") }) {
        self.handler = handler
        Self.registryLock.lock()
        let port = Self.nextPort
        Self.nextPort += 1
        Self.registryLock.unlock()
        baseURL = URL(string: "http://127.0.0.1:\(port)")!
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [StubURLProtocol.self]
        config.timeoutIntervalForRequest = 5
        session = URLSession(configuration: config)
        Self.registryLock.lock()
        Self.registry[port] = self
        Self.registryLock.unlock()
    }

    deinit {
        Self.registryLock.lock()
        Self.registry[baseURL.port ?? 0] = nil
        Self.registryLock.unlock()
    }

    static func server(for port: Int) -> StubServer? {
        registryLock.lock()
        defer { registryLock.unlock() }
        return registry[port]
    }

    var requests: [RecordedRequest] {
        lock.lock()
        defer { lock.unlock() }
        return recorded
    }

    func requests(to path: String) -> [RecordedRequest] {
        requests.filter { $0.target == path || $0.target.hasPrefix(path + "?") }
    }

    func setHandler(_ handler: @escaping (RecordedRequest) -> StubResponse) {
        lock.lock()
        self.handler = handler
        lock.unlock()
    }

    fileprivate func respond(to request: RecordedRequest) -> StubResponse {
        lock.lock()
        recorded.append(request)
        let handler = self.handler
        lock.unlock()
        return handler(request)
    }

    func client(key: DeviceKey = Fixture.key(), deviceId: String? = "dev-1", now: @escaping () -> Date = Date.init, checksAPIVersion: Bool = false) -> APIClient {
        APIClient(baseURL: baseURL, signer: RequestSigner(key: key, now: now), deviceId: deviceId,
                  session: session, streamSession: session, checksAPIVersion: checksAPIVersion)
    }
}

final class StubURLProtocol: URLProtocol {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        guard let url = request.url, let server = StubServer.server(for: url.port ?? 0) else {
            client?.urlProtocol(self, didFailWithError: URLError(.cannotConnectToHost))
            return
        }
        let response = server.respond(to: RecordedRequest(request: request, body: Self.body(of: request)))
        if let delay = response.delay {
            DispatchQueue.global().asyncAfter(deadline: .now() + delay) { [weak self] in
                guard let self, !self.stopped else { return }
                self.deliver(response, url: url)
            }
        } else {
            deliver(response, url: url)
        }
    }

    private let stateLock = NSLock()
    private var isStopped = false
    private var stopped: Bool {
        stateLock.lock()
        defer { stateLock.unlock() }
        return isStopped
    }

    private func deliver(_ response: StubResponse, url: URL) {
        if let error = response.transportError {
            client?.urlProtocol(self, didFailWithError: error)
            return
        }
        let http = HTTPURLResponse(url: url, statusCode: response.status, httpVersion: "HTTP/1.1", headerFields: response.headers)!
        client?.urlProtocol(self, didReceive: http, cacheStoragePolicy: .notAllowed)
        for chunk in response.chunks { client?.urlProtocol(self, didLoad: chunk) }
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {
        stateLock.lock()
        isStopped = true
        stateLock.unlock()
    }

    /// URLSession hands a protocol the body as a stream, not as `httpBody`.
    private static func body(of request: URLRequest) -> Data? {
        if let body = request.httpBody { return body }
        guard let stream = request.httpBodyStream else { return nil }
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        while stream.hasBytesAvailable {
            let n = stream.read(&buffer, maxLength: buffer.count)
            if n <= 0 { break }
            data.append(buffer, count: n)
        }
        return data
    }
}

/// Stand-in for `Task.sleep`: records every requested delay, then either returns at once or never returns
/// (until cancelled), so retry loops do not spin during a test.
@MainActor
final class SleepRecorder {
    enum Mode {
        case immediate
        case hang
    }

    var mode: Mode
    private(set) var delays: [TimeInterval] = []

    init(_ mode: Mode = .hang) { self.mode = mode }

    /// Holds the recorder strongly: environments keep only this closure.
    var sleep: (TimeInterval) async throws -> Void {
        { seconds in
            self.delays.append(seconds)
            if self.mode == .hang {
                try await Task.sleep(nanoseconds: 3_600 * 1_000_000_000)
            }
        }
    }
}

extension XCTestCase {
    /// Waits (polling on the main actor) until `condition` holds, failing after `timeout`.
    @MainActor
    func eventually(timeout: TimeInterval = 3, file: StaticString = #filePath, line: UInt = #line,
                    _ condition: @MainActor () -> Bool) async {
        let deadline = Date().addingTimeInterval(timeout)
        while !condition() {
            if Date() > deadline {
                XCTFail("condition not met within \(timeout)s", file: file, line: line)
                return
            }
            try? await Task.sleep(nanoseconds: 10_000_000)
        }
    }
}

func eventJSON(_ id: Int64, kind: String = "out", outlet: String? = "app", text: String = "hi", type: String? = "reply",
               via: String? = nil, clientId: String? = nil) -> String {
    var fields = ["\"id\":\(id)", "\"kind\":\"\(kind)\"", "\"text\":\"\(text)\"", "\"createdAt\":1792690000000"]
    if let outlet { fields.append("\"outlet\":\"\(outlet)\"") }
    if let type, kind == "out" { fields.append("\"type\":\"\(type)\"") }
    if let via { fields.append("\"via\":\"\(via)\"") }
    if let clientId { fields.append("\"clientId\":\"\(clientId)\"") }
    return "{" + fields.joined(separator: ",") + "}"
}

func historyJSON(_ events: [String], oldest: Int64, watermark: Int64) -> String {
    "{\"events\":[\(events.joined(separator: ","))],\"oldest\":\(oldest),\"watermark\":\(watermark)}"
}

// MARK: Phase 2 events

/// JSON text for a dictionary (keys sorted, so requests and expectations compare as strings).
func jsonText(_ object: Any) -> String {
    let data = try! JSONSerialization.data(withJSONObject: object, options: [.sortedKeys, .withoutEscapingSlashes])
    return String(decoding: data, as: UTF8.self)
}

func approvalEventJSON(_ id: Int64, approvalId: String, tool: String = "Bash", preview: String = "rm -rf build/",
                       task: Int? = nil, outlet: String = "app", createdAt: Int64 = 1_792_690_000_000) -> String {
    var approval: [String: Any] = ["id": approvalId, "tool": tool, "preview": preview, "expiresAt": createdAt + 600_000]
    if let task { approval["task"] = task }
    return jsonText(["id": id, "kind": "out", "outlet": outlet, "type": "approval", "text": "Discord 上的全文",
                     "createdAt": createdAt, "approval": approval] as [String: Any])
}

func questionEventJSON(_ id: Int64, questionId: String, index: Int = 0, kind: String = "ask", question: String = "要把 /ask 删掉吗？",
                       header: String = "删除", options: [String] = ["删掉", "留着"], multiSelect: Bool = false,
                       outlet: String = "app", createdAt: Int64 = 1_792_690_000_000) -> String {
    let item: [String: Any] = ["question": question, "header": header, "multiSelect": multiSelect,
                               "options": options.map { ["label": $0, "description": "说明：" + $0] }]
    return jsonText(["id": id, "kind": "out", "outlet": outlet, "type": "question", "text": "Discord 上的全文",
                     "createdAt": createdAt,
                     "question": ["id": questionId, "index": index, "kind": kind, "item": item, "expiresAt": createdAt + 600_000]]
                    as [String: Any])
}

func decisionJSON(_ id: Int64, target: String, targetId: String, status: String, index: Int? = nil, text: String = "",
                  via: String = "discord", answer: String? = nil) -> String {
    var fields: [String: Any] = ["id": id, "kind": "decision", "outlet": "discord-dm", "createdAt": 1_792_690_100_000,
                                 "target": target, "targetId": targetId, "status": status, "via": via, "text": text]
    if let index { fields["index"] = index }
    if let answer { fields["answer"] = answer }
    return jsonText(fields)
}

func sessionJSON(_ id: Int64, reason: String?, createdAt: Int64 = 1_792_690_200_000) -> String {
    var fields: [String: Any] = ["id": id, "kind": "session", "text": "", "createdAt": createdAt]
    if let reason { fields["reason"] = reason }
    return jsonText(fields)
}

func inEventJSON(_ id: Int64, text: String, via: String = "app", outlet: String = "app", clientId: String? = nil,
                 handled: String? = nil, createdAt: Int64 = 1_792_690_000_000) -> String {
    var fields: [String: Any] = ["id": id, "kind": "in", "outlet": outlet, "text": text, "via": via, "createdAt": createdAt]
    if let clientId { fields["clientId"] = clientId }
    if let handled { fields["handled"] = handled }
    return jsonText(fields)
}

func decodeEvent(_ json: String) -> ChatEvent {
    try! JSONDecoder().decode(ChatEvent.self, from: Data(json.utf8))
}

/// A timeline holding these events.
func timeline(_ events: [String]) -> Timeline {
    var timeline = Timeline()
    timeline.merge(events.map(decodeEvent))
    return timeline
}

/// 32 hex digits, as the server's IDs are.
func hexId(_ n: Int) -> String { String(repeating: String(n % 10), count: 32) }

func assertNoPrivateKey(in request: RecordedRequest, file: StaticString = #filePath, line: UInt = #line) {
    let secret = Fixture.privateKeyRaw.base64EncodedString()
    let headers = (request.request.allHTTPHeaderFields ?? [:]).map { $0.key + ":" + $0.value }.joined(separator: "\n")
    XCTAssertFalse(headers.contains(secret), file: file, line: line)
    XCTAssertFalse((request.body.map { String(decoding: $0, as: UTF8.self) } ?? "").contains(secret), file: file, line: line)
}
