import Foundation

/// This phone signed in to the Heya account. The key signs the cloud API, the v2 relay hello and heya's App API alike.
struct CloudSession: Codable, Equatable {
    /// The account it signed in to; after a merge, the account it is now.
    var account: String
    let device: String
    /// This phone's name in the account.
    var name: String
    /// How it signed in, for the account page: `a***@qq.com`, `GitHub`.
    var who: String
    var signInLabel: String { Self.signInCode(who) == "mac-approval" ? L.cloud.macApproval : who }
    static func signInCode(_ value: String) -> String {
        value == "Mac 批准" ? "mac-approval" : value // l10n:content 匹配旧版存下来的登录方式
    }
    let key: StoredDeviceKey
}

/// A Mac whose host key this phone checked (the six digits, and heya said active): from then on the relay handshake
/// accepts that key alone.
struct HostPin: Codable, Equatable {
    let hostKey: Data
    var name: String
    let pinnedAt: Date
}

struct CloudHosts: Codable, Equatable {
    var pins: [String: HostPin] = [:]
    /// The Mac last chosen; reopening goes back to it.
    var selected: String?
}

/// The cloud account's keychain items.
struct CloudStore {
    let secrets: SecretStore

    static let sessionAccount = "cloud-session"
    static let hostsAccount = "cloud-hosts"
    /// The key made for a sign-in, kept until the sign-in is saved: finishing again (after a crash, or a lost
    /// answer) signs in the same device instead of leaving one behind in the account.
    static let pendingKeyAccount = "cloud-pending-key"

    func loadSession() -> (CloudSession, DeviceKey)? {
        guard let data = try? secrets.read(Self.sessionAccount),
              var session = try? JSONDecoder().decode(CloudSession.self, from: data),
              let key = try? DeviceKeys.load(session.key) else { return nil }
        session.who = CloudSession.signInCode(session.who)
        return (session, key)
    }

    func saveSession(_ session: CloudSession) throws {
        try secrets.write(try JSONEncoder().encode(session), account: Self.sessionAccount)
        try? secrets.delete(Self.pendingKeyAccount)
    }

    /// The sign-in's key: the one kept from an unfinished sign-in, or a new one kept now.
    func pendingKey(generate: () throws -> DeviceKey) throws -> DeviceKey {
        if let data = try? secrets.read(Self.pendingKeyAccount), let stored = try? JSONDecoder().decode(StoredDeviceKey.self, from: data),
           let key = try? DeviceKeys.load(stored) {
            return key
        }
        let key = try generate()
        try secrets.write(try JSONEncoder().encode(key.stored), account: Self.pendingKeyAccount)
        return key
    }

    /// A key the account refused for good (`key-revoked`): the next sign-in makes another.
    func dropPendingKey() {
        try? secrets.delete(Self.pendingKeyAccount)
    }

    func loadHosts() -> CloudHosts {
        guard let data = try? secrets.read(Self.hostsAccount), let hosts = try? JSONDecoder().decode(CloudHosts.self, from: data) else {
            return CloudHosts()
        }
        return hosts
    }

    func saveHosts(_ hosts: CloudHosts) throws {
        try secrets.write(try JSONEncoder().encode(hosts), account: Self.hostsAccount)
    }

    /// Signs out here: the session, its key and the pins go. Deleting the item is what burns the key: a Secure
    /// Enclave key is only reachable through the blob kept in it.
    func clear() {
        try? secrets.delete(Self.sessionAccount)
        try? secrets.delete(Self.hostsAccount)
        try? secrets.delete(Self.pendingKeyAccount)
    }
}
