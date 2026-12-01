import Foundation

/// One Heya cloud node (heya-relay `docs/design/cloud-account.md` §1.4): `cn` (Tencent Cloud, Shanghai) or `intl`
/// (Oracle). Both hold the whole account and device roster, so anything but a sign-in can go to either.
struct CloudNode: Equatable, Sendable {
    let id: String
    /// `https://<host>`: the cloud API, and `wss://<host>/v2/client` for the relay.
    let api: URL

    var clientEndpoint: URL {
        var parts = URLComponents(url: api, resolvingAgainstBaseURL: false)!
        parts.scheme = parts.scheme == "http" ? "ws" : "wss"
        parts.path = "/v2/client"
        return parts.url!
    }

    /// Only https, or plain http to this machine (tests against a local node).
    init?(id: String, api: String) {
        guard !id.isEmpty, let parts = URLComponents(string: api), let scheme = parts.scheme, let host = parts.host, !host.isEmpty,
              parts.query == nil, parts.fragment == nil, parts.user == nil, parts.path.trimmingCharacters(in: CharacterSet(charactersIn: "/")).isEmpty
        else { return nil }
        let local = host == "127.0.0.1" || host == "localhost"
        guard scheme == "https" || (scheme == "http" && local) else { return nil }
        var origin = URLComponents()
        origin.scheme = scheme
        origin.host = host
        origin.port = parts.port
        guard let url = origin.url else { return nil }
        self.id = id
        self.api = url
    }
}

enum CloudNodes {
    static let builtin = parse(Bundle.main.object(forInfoDictionaryKey: "HeyaCloudNodes") as? String ?? "")

    static func parse(_ configured: String) -> [CloudNode] {
        let text = configured.trimmingCharacters(in: .whitespacesAndNewlines)
        guard text != "off" else { return [] }
        return text.split(separator: ",").compactMap { entry in
            let fields = entry.split(separator: "=", maxSplits: 1)
            guard fields.count == 2 else { return nil }
            return CloudNode(id: String(fields[0]), api: String(fields[1]))
        }
    }

    /// `cn` when the phone's region or time zone is mainland China's, `intl` otherwise (same as Heya Mac,
    /// `apps/desktop/internal/cloud/nodes.go` `Region`).
    static func region(locale: Locale = .current, zone: TimeZone = .current) -> String {
        if locale.region?.identifier == "CN" { return "cn" }
        switch zone.identifier {
        case "Asia/Shanghai", "Asia/Chongqing", "Asia/Chungking", "Asia/Harbin", "Asia/Urumqi", "PRC": return "cn"
        default: return "intl"
        }
    }

    /// How the account page names a node.
    static func name(_ id: String) -> String { id == "cn" ? L.cloud.china : L.cloud.international }
}

/// Which node to try first, shared by the cloud API and the relay so a switch on one is a switch on both: the
/// region's node first, and once a node has answered, that one first.
final class NodeOrder: @unchecked Sendable {
    let nodes: [CloudNode]
    private let lock = NSLock()
    private var last: String?
    private let region: String

    init(nodes: [CloudNode] = CloudNodes.builtin, region: String = CloudNodes.region()) {
        self.nodes = nodes
        self.region = region
    }

    /// Every node, the one to try first first.
    func current() -> [CloudNode] {
        lock.lock()
        let first = last ?? region
        lock.unlock()
        return nodes.filter { $0.id == first } + nodes.filter { $0.id != first }
    }

    func answered(_ id: String) {
        lock.lock()
        last = id
        lock.unlock()
    }

    /// The node that answered last, nil before any did.
    var lastAnswered: String? {
        lock.lock()
        defer { lock.unlock() }
        return last
    }

    func node(_ id: String) -> CloudNode? { nodes.first { $0.id == id } }
}
