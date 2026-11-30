import CryptoKit
import Foundation
import Security

/// Request signing as the app API contract defines it (`heya-app-v1`). Every request is signed, the SSE GET too.
enum HeyaSignature {
    static let version = "heya-app-v1"

    enum Header {
        static let device = "X-Heya-Device"
        static let timestamp = "X-Heya-Timestamp"
        static let nonce = "X-Heya-Nonce"
        static let signature = "X-Heya-Signature"
    }

    /// The text that gets signed: six lines joined by `\n`, no newline after the last one.
    /// `path` is the request target exactly as on the request line, query string included.
    static func signingString(method: String, path: String, timestamp: String, nonce: String, bodySHA256: String) -> String {
        [version, method.uppercased(), path, timestamp, nonce, bodySHA256].joined(separator: "\n")
    }

    /// Lower-case hex SHA-256 of the raw body bytes; with no body, of the empty string.
    static func bodySHA256(_ body: Data?) -> String {
        SHA256.hash(data: body ?? Data()).map { String(format: "%02x", $0) }.joined()
    }

    /// Milliseconds since 1970 as a decimal integer.
    static func timestamp(_ date: Date) -> String {
        String(Int64((date.timeIntervalSince1970 * 1000).rounded(.down)))
    }

    /// 32 characters of `[A-Za-z0-9_-]` carrying 192 random bits (the contract asks for 16–64 characters and at least 128 bits).
    static func makeNonce() -> String {
        Base64URL.encode(randomBytes(24))
    }

    static func randomBytes(_ count: Int) -> Data {
        var bytes = [UInt8](repeating: 0, count: count)
        if SecRandomCopyBytes(kSecRandomDefault, count, &bytes) != errSecSuccess {
            var generator = SystemRandomNumberGenerator()
            for i in bytes.indices { bytes[i] = UInt8.random(in: .min ... .max, using: &generator) }
        }
        return Data(bytes)
    }
}

/// Signs requests with this device's key. The clock and nonce source are injectable so tests can pin them.
struct RequestSigner {
    let key: DeviceKey
    var now: () -> Date = Date.init
    var makeNonce: () -> String = HeyaSignature.makeNonce

    /// The four `X-Heya-*` headers. `deviceId` is nil only for `POST /api/pair`.
    func headers(method: String, path: String, body: Data?, deviceId: String?) throws -> [String: String] {
        let timestamp = HeyaSignature.timestamp(now())
        let nonce = makeNonce()
        let text = HeyaSignature.signingString(
            method: method, path: path, timestamp: timestamp, nonce: nonce,
            bodySHA256: HeyaSignature.bodySHA256(body)
        )
        let signature = try key.signature(for: Data(text.utf8))
        var headers = [
            HeyaSignature.Header.timestamp: timestamp,
            HeyaSignature.Header.nonce: nonce,
            HeyaSignature.Header.signature: signature.base64EncodedString(),
        ]
        if let deviceId { headers[HeyaSignature.Header.device] = deviceId }
        return headers
    }
}

enum Base64URL {
    static func encode(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    /// Accepts input with or without `=` padding; nil for anything outside the base64url alphabet.
    static func decode(_ text: String) -> Data? {
        var body = Substring(text)
        while body.hasSuffix("=") { body = body.dropLast() }
        guard !body.isEmpty, body.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_") }) else {
            return nil
        }
        var standard = body.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        switch standard.count % 4 {
        case 0: break
        case 2: standard += "=="
        case 3: standard += "="
        default: return nil
        }
        return Data(base64Encoded: standard)
    }
}
