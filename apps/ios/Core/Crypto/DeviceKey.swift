import CryptoKit
import Foundation
import Security

/// This phone's P-256 signing key. On a real phone it is made in the Secure Enclave and never leaves it;
/// the simulator has no Secure Enclave, so there it is a software key. Either way the keychain keeps what is
/// needed to load it again (`stored`): the Secure Enclave's wrapped blob, or the software key's raw bytes.
protocol DeviceKey {
    /// X9.63 uncompressed point: 65 bytes, starting with 0x04.
    var publicKeyX963: Data { get }
    /// ECDSA P-256 over SHA-256 of `data`, DER encoded.
    func signature(for data: Data) throws -> Data
    var stored: StoredDeviceKey { get }
}

struct StoredDeviceKey: Codable, Equatable {
    enum Kind: String, Codable {
        case secureEnclave
        case software
    }

    var kind: Kind
    var data: Data
}

struct SoftwareDeviceKey: DeviceKey {
    let key: P256.Signing.PrivateKey

    init() { key = P256.Signing.PrivateKey() }
    init(rawRepresentation: Data) throws { key = try P256.Signing.PrivateKey(rawRepresentation: rawRepresentation) }

    var publicKeyX963: Data { key.publicKey.x963Representation }
    func signature(for data: Data) throws -> Data { try key.signature(for: data).derRepresentation }
    var stored: StoredDeviceKey { StoredDeviceKey(kind: .software, data: key.rawRepresentation) }
}

struct SecureEnclaveDeviceKey: DeviceKey {
    let key: SecureEnclave.P256.Signing.PrivateKey

    /// A new key that can sign without Face ID or the passcode, once the phone has been unlocked after boot,
    /// and that stays on this phone (not in backups).
    init() throws {
        var error: Unmanaged<CFError>?
        guard let access = SecAccessControlCreateWithFlags(
            nil, kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly, .privateKeyUsage, &error
        ) else {
            throw error?.takeRetainedValue() ?? DeviceKeyError.accessControl
        }
        key = try SecureEnclave.P256.Signing.PrivateKey(compactRepresentable: false, accessControl: access)
    }

    init(dataRepresentation: Data) throws {
        key = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: dataRepresentation)
    }

    var publicKeyX963: Data { key.publicKey.x963Representation }
    func signature(for data: Data) throws -> Data { try key.signature(for: data).derRepresentation }
    var stored: StoredDeviceKey { StoredDeviceKey(kind: .secureEnclave, data: key.dataRepresentation) }
}

enum DeviceKeyError: Error {
    case accessControl
}

enum DeviceKeys {
    /// A Secure Enclave key where there is one (real phones), a software key otherwise (simulator).
    static func generate(secureEnclave: Bool = SecureEnclave.isAvailable) throws -> DeviceKey {
        secureEnclave ? try SecureEnclaveDeviceKey() : SoftwareDeviceKey()
    }

    static func load(_ stored: StoredDeviceKey) throws -> DeviceKey {
        switch stored.kind {
        case .secureEnclave: return try SecureEnclaveDeviceKey(dataRepresentation: stored.data)
        case .software: return try SoftwareDeviceKey(rawRepresentation: stored.data)
        }
    }
}
