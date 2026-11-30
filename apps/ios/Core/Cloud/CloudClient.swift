import CryptoKit
import Foundation

/// A node's refusal: its status and error code, never its body's words.
struct CloudError: Error, Equatable {
    let status: Int
    let code: String
    /// `use-node`: where to go instead.
    var node: String? = nil
}

enum CloudFailure: Error, Equatable {
    /// No node answered in time.
    case unreachable
    /// A node answered with something that is not what the contract says.
    case unreadable
}

/// A sign-in under way. It lives in one node's memory alone, so start and finish go to that node.
struct LoginFlow: Equatable, Sendable {
    let node: CloudNode
    let id: String
    let kind: String
    /// The email address, for the page.
    var to: String = ""
    /// Seconds before another code may be asked for.
    var resend: Int = 0
    /// OAuth: the page to open in the browser.
    var url: URL? = nil
}

struct CloudLogin: Decodable, Equatable, Sendable {
    let account: String
    let device: String
    var new: Bool? = nil
    /// The address this sign-in proved is another account's: ask whether to merge.
    var merge: MergeOffer? = nil
    /// GitHub's verified address, on no account yet: offer to add it by email code.
    var suggestEmail: String? = nil
}

struct LoginMethods: Decodable, Equatable, Sendable {
    let methods: [String]
    /// Methods done on another node: `{"google":"intl"}` on cn, which does not list Google itself.
    var via: [String: String]? = nil

    /// Every way to sign in: this node's and the ones done on the other.
    var offered: [String] { methods + (via ?? [:]).keys.sorted().filter { !methods.contains($0) } }
}

struct CloudAccount: Decodable, Equatable, Sendable {
    let account: String
    var region: String? = nil
    var identities: [String]? = nil
    /// The same, with their kind; older nodes leave it out (`methods` reads `identities` then).
    var logins: [LoginMethod]? = nil
    let device: String
}

/// One device of the account (`GET /v1/devices`).
struct CloudDevice: Decodable, Equatable, Identifiable, Sendable {
    let id: String
    /// `host` (a Mac's Heya, phones can connect to it) or `client` (Heya on a Mac or iPhone).
    let kind: String
    let name: String
    /// Milliseconds.
    var added: Int64? = nil
    var isSelf: Bool = false
    var online: Bool? = nil
    var platform: String? = nil

    var kindDescription: String {
        if platform == "windows" { return L.cloud.windowsKind }
        return kind == "host" ? L.cloud.hostDescription : L.cloud.clientDescription
    }

    enum CodingKeys: String, CodingKey { case id, kind, name, added, online, platform, isSelf = "self" }

    init(id: String, kind: String, name: String, added: Int64? = nil, isSelf: Bool = false, online: Bool? = nil) {
        self.id = id
        self.kind = kind
        self.name = name
        self.added = added
        self.isSelf = isSelf
        self.online = online
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        kind = try c.decode(String.self, forKey: .kind)
        name = try c.decode(String.self, forKey: .name)
        added = try c.decodeIfPresent(Int64.self, forKey: .added)
        isSelf = try c.decodeIfPresent(Bool.self, forKey: .isSelf) ?? false
        online = try c.decodeIfPresent(Bool.self, forKey: .online)
        platform = try c.decodeIfPresent(String.self, forKey: .platform)
    }
}

/// A Mac of the account phones can use: its host key is what the six digits and the relay handshake use.
struct HostInfo: Equatable, Identifiable, Sendable {
    let id: String
    let name: String
    /// X25519 public key, 32 bytes.
    let hostKey: Data
    let online: Bool
}

/// A signed-in device: its cloud ID and key.
struct CloudSigner {
    let device: String
    let key: DeviceKey
    var now: () -> Date = Date.init
}

/// Heya iPhone's side of the cloud account API (heya-relay `cloud/api.go`; Heya Mac's `internal/cloud/client.go`).
/// Each call goes to the node `NodeOrder` puts first; a node that does not answer within `wait`, cannot be reached,
/// or answers 502/503/504 sends the call to the other, signed again for it. A refusal (4xx) is an answer: the other
/// node has the same roster and would say the same. Sign-ins stay on the node they began on.
final class CloudClient: @unchecked Sendable {
    let order: NodeOrder
    private let session: URLSession
    let wait: TimeInterval

    static let defaultWait: TimeInterval = 4

    init(order: NodeOrder, session: URLSession = CloudClient.defaultSession, wait: TimeInterval = CloudClient.defaultWait) {
        self.order = order
        self.session = session
        self.wait = wait
    }

    static let defaultSession: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.waitsForConnectivity = false
        return URLSession(configuration: config)
    }()

    // MARK: Signing

    /// What a device signs for each cloud request (heya-relay `cloud/auth.go` `SignedString`): the node's ID stops a
    /// request signed for one node being replayed at the other.
    static func signedString(node: String, method: String, path: String, timestamp: String, nonce: String, body: Data) -> Data {
        let sum = SHA256.hash(data: body).map { String(format: "%02x", $0) }.joined()
        return Data(["heya-cloud-v1", node, method, path, timestamp, nonce, sum].joined(separator: "\n").utf8)
    }

    /// What a signing-in device signs: it binds the flow to its key (`cloud/auth.go` `JoinMessage`).
    static func joinMessage(flow: String, key: Data) -> Data {
        Data(("heya-cloud-v1 join\n" + flow + "\n" + key.base64EncodedString()).utf8)
    }

    // MARK: Sign-in

    func methods() async throws -> (LoginMethods, CloudNode) {
        var out: LoginMethods?
        let node = try await call(order.current(), Request(method: "GET", path: "/v1/auth/methods")) { out = try Self.decode($0) }
        guard let out else { throw CloudFailure.unreadable }
        return (out, node)
    }

    func startCode(email: String) async throws -> LoginFlow {
        struct Out: Decodable { let flow: String; var resend: Int? }
        let to = email.trimmingCharacters(in: .whitespacesAndNewlines)
        var out: Out?
        let node = try await call(order.current(), Request(method: "POST", path: "/v1/auth/code/start", body: ["kind": "email", "to": to])) {
            out = try Self.decode($0)
        }
        guard let out, !out.flow.isEmpty else { throw CloudFailure.unreadable }
        return LoginFlow(node: node, id: out.flow, kind: "email", to: to, resend: out.resend ?? 60)
    }

    func finishCode(_ flow: LoginFlow, code: String, name: String, key: DeviceKey) async throws -> CloudLogin {
        try await finish(flow, path: "/v1/auth/code/finish", extra: ["code": code.trimmingCharacters(in: .whitespacesAndNewlines)], name: name, key: key)
    }

    /// GitHub or Google, on the node `via` names (cn sends Google to intl), or the one that listed the methods.
    func oauthStart(_ kind: String, on node: CloudNode) async throws -> LoginFlow {
        struct Out: Decodable { let flow: String; let url: String }
        var out: Out?
        let path = "/v1/auth/oauth/" + (kind.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? kind) + "/start"
        _ = try await call([node], Request(method: "POST", path: path)) { out = try Self.decode($0) }
        guard let out, !out.flow.isEmpty, let url = URL(string: out.url), url.scheme == "https" || url.scheme == "http" else {
            throw CloudFailure.unreadable
        }
        return LoginFlow(node: node, id: out.flow, kind: kind, url: url)
    }

    func oauthFinish(_ flow: LoginFlow, result: String, name: String, key: DeviceKey) async throws -> CloudLogin {
        try await finish(flow, path: "/v1/auth/oauth/finish", extra: ["result": result], name: name, key: key)
    }

    private func finish(_ flow: LoginFlow, path: String, extra: [String: String], name: String, key: DeviceKey) async throws -> CloudLogin {
        let publicKey = key.publicKeyX963
        let sig = try key.signature(for: Self.joinMessage(flow: flow.id, key: publicKey))
        var body: [String: Any] = extra
        body["flow"] = flow.id
        body["sig"] = sig.base64EncodedString()
        body["device"] = ["kind": "client", "platform": "ios", "name": name, "key": publicKey.base64EncodedString()]
        var out: CloudLogin?
        // The flow lives on its node alone: no other is tried.
        _ = try await call([flow.node], Request(method: "POST", path: path, body: body)) { out = try Self.decode($0) }
        guard var out, !out.account.isEmpty, !out.device.isEmpty else { throw CloudFailure.unreadable }
        out.merge?.node = flow.node
        return out
    }

    // MARK: Signed in

    func account(_ s: CloudSigner) async throws -> CloudAccount {
        var out: CloudAccount?
        _ = try await call(order.current(), Request(method: "GET", path: "/v1/account", signer: s)) { out = try Self.decode($0) }
        guard let out else { throw CloudFailure.unreadable }
        return out
    }

    func hosts(_ s: CloudSigner) async throws -> [HostInfo] {
        struct View: Decodable { let id: String; let name: String; var hostKey: String?; var online: Bool? }
        struct Out: Decodable { let hosts: [View] }
        var out: Out?
        _ = try await call(order.current(), Request(method: "GET", path: "/v1/hosts", signer: s)) { out = try Self.decode($0) }
        guard let out else { throw CloudFailure.unreadable }
        return out.hosts.compactMap { view in
            guard let raw = view.hostKey.flatMap({ Data(base64Encoded: $0) }), raw.count == 32 else { return nil }
            return HostInfo(id: view.id, name: view.name, hostKey: raw, online: view.online ?? false)
        }
    }

    func devices(_ s: CloudSigner) async throws -> [CloudDevice] {
        struct Out: Decodable { let devices: [CloudDevice] }
        var out: Out?
        _ = try await call(order.current(), Request(method: "GET", path: "/v1/devices", signer: s)) { out = try Self.decode($0) }
        guard let out else { throw CloudFailure.unreadable }
        return out.devices
    }

    func rename(_ s: CloudSigner, id: String, name: String) async throws {
        _ = try await call(order.current(), Request(method: "POST", path: "/v1/devices/" + Self.escape(id) + "/name", body: ["name": name], signer: s)) { _ in }
    }

    /// Removes a device for good; removing this one signs out, and its key never signs in again.
    func revoke(_ s: CloudSigner, id: String) async throws {
        _ = try await call(order.current(), Request(method: "DELETE", path: "/v1/devices/" + Self.escape(id), signer: s)) { _ in }
    }

    // MARK: Calls

    struct Request {
        let method: String
        let path: String
        var body: [String: Any]? = nil
        var signer: CloudSigner? = nil
    }

    /// Tries `nodes` in turn until one answers; returns the node that did. `read` gets a 2xx body.
    @discardableResult
    func call(_ nodes: [CloudNode], _ r: Request, read: (Data) throws -> Void) async throws -> CloudNode {
        var lastError: Error = CloudFailure.unreachable
        for node in nodes {
            do {
                let data = try await send(node, r)
                order.answered(node.id)
                try read(data)
                return node
            } catch let error as CloudError where !Self.gateway(error.status) && error.code != "unauthorized" {
                order.answered(node.id)
                throw error
            } catch is CancellationError {
                throw CancellationError()
            } catch let error as CloudFailure where error == .unreadable {
                throw error
            } catch {
                if Task.isCancelled { throw CancellationError() }
                lastError = error
            }
        }
        if lastError is CloudError { throw lastError }
        throw CloudFailure.unreachable
    }

    /// 502/503/504 is a node not answering; `unauthorized` may be a device signed in a second ago on the other node
    /// and not copied here yet (about a second), so the other node is asked too.
    private static func gateway(_ status: Int) -> Bool { status == 502 || status == 503 || status == 504 }

    private func send(_ node: CloudNode, _ r: Request) async throws -> Data {
        let body = try r.body.map { try JSONSerialization.data(withJSONObject: $0, options: [.sortedKeys]) } ?? Data()
        var request = URLRequest(url: URL(string: r.path, relativeTo: node.api)!.absoluteURL)
        request.httpMethod = r.method
        request.timeoutInterval = wait
        if !body.isEmpty {
            request.httpBody = body
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        if let s = r.signer {
            let ts = HeyaSignature.timestamp(s.now())
            let nonce = HeyaSignature.makeNonce()
            let sig = try s.key.signature(for: Self.signedString(node: node.id, method: r.method, path: r.path, timestamp: ts, nonce: nonce, body: body))
            request.setValue(s.device, forHTTPHeaderField: "X-Heya-Device")
            request.setValue(ts, forHTTPHeaderField: "X-Heya-Timestamp")
            request.setValue(nonce, forHTTPHeaderField: "X-Heya-Nonce")
            request.setValue(sig.base64EncodedString(), forHTTPHeaderField: "X-Heya-Signature")
        }
        let (data, response) = try await withWait { try await self.session.data(for: request) }
        guard let http = response as? HTTPURLResponse else { throw CloudFailure.unreadable }
        guard (200..<300).contains(http.statusCode) else {
            struct Refusal: Decodable { var error: String?; var node: String? }
            let refusal = try? JSONDecoder().decode(Refusal.self, from: data)
            throw CloudError(status: http.statusCode, code: refusal?.error ?? String(http.statusCode), node: refusal?.node)
        }
        return data
    }

    /// The node gets `wait` to answer in full, not just to start.
    private func withWait<T: Sendable>(_ work: @escaping @Sendable () async throws -> T) async throws -> T {
        let wait = self.wait
        return try await withThrowingTaskGroup(of: T.self) { group in
            group.addTask { try await work() }
            group.addTask {
                try await Task.sleep(nanoseconds: UInt64(wait * 1_000_000_000))
                throw URLError(.timedOut)
            }
            defer { group.cancelAll() }
            return try await group.next()!
        }
    }

    static func decode<T: Decodable>(_ data: Data) throws -> T {
        do { return try JSONDecoder().decode(T.self, from: data) } catch { throw CloudFailure.unreadable }
    }

    private static func escape(_ id: String) -> String {
        id.addingPercentEncoding(withAllowedCharacters: CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-_"))) ?? id
    }
}

/// `heya://login?r=<result>` (or `?error=<code>`), where a node sends the browser back after GitHub or Google.
enum OAuthLink {
    static func result(_ url: URL) throws -> String {
        guard url.scheme == "heya", url.host == "login" || url.path.trimmingCharacters(in: CharacterSet(charactersIn: "/")) == "login",
              let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems else {
            throw CloudFailure.unreadable
        }
        if let code = items.first(where: { $0.name == "error" })?.value {
            // Only the errors a node sends back; any other link is not ours, and its words never reach the page.
            guard code == "flow-gone" || code == "provider" else { throw CloudFailure.unreadable }
            throw CloudError(status: 400, code: code)
        }
        guard let r = items.first(where: { $0.name == "r" })?.value, !r.isEmpty else { throw CloudFailure.unreadable }
        return r
    }
}

extension CloudError {
    /// What went wrong, in words for the page.
    static func describe(_ error: Error) -> String {
        if let failure = error as? CloudFailure {
            return failure == .unreachable ? L.cloud.unreachable : L.cloud.unreadable
        }
        if error is CancellationError { return L.cloud.cancelled }
        guard let e = error as? CloudError else { return L.cloud.connectionFailed }
        switch e.code {
        case "bad-code": return L.cloud.badCode
        case "flow-gone": return L.cloud.flowGone
        case "rate-limited": return L.cloud.rateLimited
        case "revoked", "unauthorized": return L.cloud.revoked
        case "starting": return L.cloud.starting
        case "method", "not-found": return L.cloud.methodUnsupported
        case "invalid": return L.cloud.invalid
        case "key-revoked": return L.cloud.keyRevoked
        // A new account needs an invite, which the phone has no field for: sign up on the Mac.
        case "invite-required": return L.cloud.inviteRequired
        case "account-disabled": return L.cloud.accountDisabled
        case "provider": return L.cloud.providerFailed
        case "identity-taken": return L.cloud.linkTaken
        case "use-email": return L.cloud.useEmail
        default: return L.cloud.refused(e.status)
        }
    }
}
