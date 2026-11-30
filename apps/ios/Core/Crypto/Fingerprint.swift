import CryptoKit
import Foundation

/// The device fingerprint that the phone and the Mac terminal both show, so the owner can compare them:
/// the first 10 bytes of SHA-256 over the 65-byte public key, upper-case hex, a `-` after every 4 digits,
/// e.g. `3F2A-9C10-77B4-0E21-A5D3`.
enum Fingerprint {
    static func of(publicKeyX963 key: Data) -> String {
        let hex = SHA256.hash(data: key).prefix(10).map { String(format: "%02X", $0) }.joined()
        var groups: [Substring] = []
        var rest = Substring(hex)
        while !rest.isEmpty {
            groups.append(rest.prefix(4))
            rest = rest.dropFirst(4)
        }
        return groups.joined(separator: "-")
    }
}
