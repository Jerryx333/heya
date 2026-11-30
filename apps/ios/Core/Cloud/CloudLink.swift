import Foundation

// Another way to sign in, and two accounts made one (heya-relay `cloud/link.go`; Heya Mac's
// `internal/cloud/link.go`). A signed-in phone adds an email, GitHub or Google by proving it there; when what it
// proved is another account's, the node offers to merge the two, and nothing happens until the person says yes.
// When only GitHub's address tied the two (its "verified" may be a former owner's), yes also takes a code mailed to
// that address (`codeTo`); GitHub's address on no account is only suggested (`suggestEmail`), added by email code.

/// One way to sign in to the account (`GET /v1/account` `logins`).
struct LoginMethod: Decodable, Equatable, Sendable {
    /// `email`, `phone`, `github`, `google`.
    let kind: String
    let display: String
}

/// A device of the other account, in use.
struct MergeDevice: Decodable, Equatable, Sendable {
    let kind: String
    var platform: String? = nil
    let name: String
}

/// The other account the proof belongs to, as the question shows it. `node` is where the offer was made: it lives
/// there alone, so the answer goes there.
struct MergeOffer: Decodable, Equatable, Sendable {
    let token: String
    var identities: [String] = []
    var devices: [MergeDevice] = []
    /// The address (masked) a code must come from before the merge; the first yes mails it. nil: yes is enough.
    var codeTo: String? = nil
    var node: CloudNode? = nil

    enum CodingKeys: String, CodingKey { case token, identities, devices, codeTo }

    init(token: String, identities: [String] = [], devices: [MergeDevice] = [], codeTo: String? = nil, node: CloudNode? = nil) {
        self.token = token
        self.identities = identities
        self.devices = devices
        self.codeTo = codeTo
        self.node = node
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        token = try c.decode(String.self, forKey: .token)
        identities = try c.decodeIfPresent([String].self, forKey: .identities) ?? []
        devices = try c.decodeIfPresent([MergeDevice].self, forKey: .devices) ?? []
        codeTo = try c.decodeIfPresent(String.self, forKey: .codeTo).flatMap { $0.isEmpty ? nil : $0 }
    }
}

/// What adding a sign-in method came to: added, or the offer to merge (both, when GitHub is added and its address is
/// another account's).
struct LinkResult: Decodable, Equatable, Sendable {
    var linked: Bool = false
    var merge: MergeOffer? = nil
    /// GitHub's verified address, on no account yet: offer to add it by email code.
    var suggestEmail: String? = nil
}

/// What saying yes to a merge came to: merged into `account`, or a code mailed to `codeTo` to bring next.
enum MergeAnswer: Equatable, Sendable {
    case merged(String)
    case codeSent(String)
}

extension CloudAccount {
    /// The account's ways to sign in; an older node without `logins` gives them by their shape.
    var methods: [LoginMethod] {
        if let logins, !logins.isEmpty { return logins }
        return (identities ?? []).map { id in
            for kind in ["github", "google"] where id.hasPrefix(kind + ": ") {
                return LoginMethod(kind: kind, display: String(id.dropFirst(kind.count + 2)))
            }
            return LoginMethod(kind: id.contains("@") ? "email" : "phone", display: id)
        }
    }
}

extension CloudClient {
    /// Mails a code to `email` to add it to the signer's account.
    func linkCodeStart(_ s: CloudSigner, email: String) async throws -> LoginFlow {
        struct Out: Decodable { let flow: String; var resend: Int? }
        let to = email.trimmingCharacters(in: .whitespacesAndNewlines)
        var out: Out?
        let node = try await call(order.current(), Request(method: "POST", path: "/v1/identities/code/start", body: ["kind": "email", "to": to], signer: s)) {
            out = try Self.decode($0)
        }
        guard let out, !out.flow.isEmpty else { throw CloudFailure.unreadable }
        return LoginFlow(node: node, id: out.flow, kind: "email", to: to, resend: out.resend ?? 60)
    }

    func linkCodeFinish(_ s: CloudSigner, _ flow: LoginFlow, code: String) async throws -> LinkResult {
        try await linkFinish(s, flow, path: "/v1/identities/code/finish", body: ["flow": flow.id, "code": code.trimmingCharacters(in: .whitespacesAndNewlines)])
    }

    /// GitHub or Google, on the node that does them (intl).
    func linkOAuthStart(_ s: CloudSigner, kind: String, on node: CloudNode) async throws -> LoginFlow {
        struct Out: Decodable { let flow: String; let url: String }
        var out: Out?
        let path = "/v1/identities/oauth/" + (kind.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? kind) + "/start"
        _ = try await call([node], Request(method: "POST", path: path, signer: s)) { out = try Self.decode($0) }
        guard let out, !out.flow.isEmpty, let url = URL(string: out.url), url.scheme == "https" || url.scheme == "http" else {
            throw CloudFailure.unreadable
        }
        return LoginFlow(node: node, id: out.flow, kind: kind, url: url)
    }

    func linkOAuthFinish(_ s: CloudSigner, _ flow: LoginFlow, result: String) async throws -> LinkResult {
        try await linkFinish(s, flow, path: "/v1/identities/oauth/finish", body: ["flow": flow.id, "result": result])
    }

    private func linkFinish(_ s: CloudSigner, _ flow: LoginFlow, path: String, body: [String: Any]) async throws -> LinkResult {
        var out: LinkResult?
        // The flow lives on its node alone. A node from before  answers the email code's finish with 204 and
        // no body when the address is added: that is linked.
        _ = try await call([flow.node], Request(method: "POST", path: path, body: body, signer: s)) {
            out = $0.isEmpty ? LinkResult(linked: true) : try Self.decode($0)
        }
        guard var out else { throw CloudFailure.unreadable }
        out.merge?.node = flow.node
        return out
    }

    /// Says yes to an offer: the signer's account and the other one become one. An offer with `codeTo` takes two:
    /// without `code` the node mails one (202 `{codeTo}`), with it the two merge.
    func merge(_ s: CloudSigner, _ offer: MergeOffer, code: String? = nil) async throws -> MergeAnswer {
        struct Out: Decodable { var account: String?; var codeTo: String? }
        guard let node = offer.node else { throw CloudError(status: 410, code: "flow-gone") }
        var body: [String: Any] = ["token": offer.token]
        if let code = code?.trimmingCharacters(in: .whitespacesAndNewlines), !code.isEmpty { body["code"] = code }
        var out: Out?
        _ = try await call([node], Request(method: "POST", path: "/v1/account/merge", body: body, signer: s)) {
            out = try Self.decode($0)
        }
        if let account = out?.account, !account.isEmpty { return .merged(account) }
        if let to = out?.codeTo, !to.isEmpty { return .codeSent(to) }
        throw CloudFailure.unreadable
    }
}
