import CryptoKit
import XCTest
@testable import Heya

final class SigningTests: XCTestCase {
    func testSigningStringIsSixLinesWithoutTrailingNewline() {
        let text = HeyaSignature.signingString(
            method: "get", path: "/api/history?before=120&limit=50", timestamp: "1792690000000",
            nonce: "AbCdEfGhIjKlMnOpQrStUv", bodySHA256: HeyaSignature.bodySHA256(nil)
        )
        XCTAssertEqual(text, Fixture.opensslSigningString)
        XCTAssertEqual(text.split(separator: "\n", omittingEmptySubsequences: false).count, 6)
        XCTAssertFalse(text.hasSuffix("\n"))
        XCTAssertTrue(text.hasPrefix("heya-app-v1\nGET\n"), "method is upper-cased")
    }

    func testBodyHashIsLowercaseHexSHA256() {
        let empty = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        XCTAssertEqual(HeyaSignature.bodySHA256(nil), empty)
        XCTAssertEqual(HeyaSignature.bodySHA256(Data()), empty)
        // `printf '{}' | shasum -a 256`
        XCTAssertEqual(HeyaSignature.bodySHA256(Data("{}".utf8)), "44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a")
    }

    func testTimestampIsWholeMilliseconds() {
        XCTAssertEqual(HeyaSignature.timestamp(Date(timeIntervalSince1970: 1_792_690_000.1239)), "1792690000123")
        XCTAssertEqual(HeyaSignature.timestamp(Date(timeIntervalSince1970: 0)), "0")
    }

    func testNoncesAreLongRandomAndInAlphabet() {
        var seen = Set<String>()
        for _ in 0..<200 {
            let nonce = HeyaSignature.makeNonce()
            XCTAssertTrue((16...64).contains(nonce.count))
            XCTAssertTrue(nonce.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_") }, nonce)
            seen.insert(nonce)
        }
        XCTAssertEqual(seen.count, 200)
        // 24 random bytes: 192 bits, above the contract's 128.
        XCTAssertEqual(Base64URL.decode(HeyaSignature.makeNonce())?.count, 24)
    }

    func testOpenSSLSignatureVerifiesWithCryptoKit() throws {
        // Same bytes, same DER format on both sides: what OpenSSL (and Node's crypto.verify) produce, CryptoKit
        // accepts, and the other way round.
        let key = try Fixture.publicKey(Data(base64Encoded: Fixture.publicKeyBase64)!)
        let signature = try P256.Signing.ECDSASignature(derRepresentation: Data(base64Encoded: Fixture.opensslSignature)!)
        XCTAssertTrue(key.isValidSignature(signature, for: Data(Fixture.opensslSigningString.utf8)))
        XCTAssertFalse(key.isValidSignature(signature, for: Data((Fixture.opensslSigningString + "x").utf8)))
    }

    func testSignedHeadersVerifyWithThePublicKey() throws {
        let key = Fixture.key()
        let signer = RequestSigner(key: key, now: { Date(timeIntervalSince1970: 1_792_690_000) },
                                   makeNonce: { "AbCdEfGhIjKlMnOpQrStUv" })
        let body = Data("{\"clientId\":\"6f1c\",\"text\":\"你好\"}".utf8)
        let headers = try signer.headers(method: "POST", path: "/api/messages", body: body, deviceId: "dev-1")

        XCTAssertEqual(headers[HeyaSignature.Header.device], "dev-1")
        XCTAssertEqual(headers[HeyaSignature.Header.timestamp], "1792690000000")
        XCTAssertEqual(headers[HeyaSignature.Header.nonce], "AbCdEfGhIjKlMnOpQrStUv")
        let der = try XCTUnwrap(headers[HeyaSignature.Header.signature].flatMap { Data(base64Encoded: $0) }, "standard base64")
        XCTAssertEqual(der.first, 0x30, "DER SEQUENCE")

        let text = "heya-app-v1\nPOST\n/api/messages\n1792690000000\nAbCdEfGhIjKlMnOpQrStUv\n" + HeyaSignature.bodySHA256(body)
        let publicKey = try Fixture.publicKey(key.publicKeyX963)
        let signature = try P256.Signing.ECDSASignature(derRepresentation: der)
        XCTAssertTrue(publicKey.isValidSignature(signature, for: Data(text.utf8)))
        // Anything else in the string, and it fails.
        let otherPath = text.replacingOccurrences(of: "/api/messages", with: "/api/message")
        XCTAssertFalse(publicKey.isValidSignature(signature, for: Data(otherPath.utf8)))
        let otherBody = "heya-app-v1\nPOST\n/api/messages\n1792690000000\nAbCdEfGhIjKlMnOpQrStUv\n" + HeyaSignature.bodySHA256(Data("{}".utf8))
        XCTAssertFalse(publicKey.isValidSignature(signature, for: Data(otherBody.utf8)))
    }

    func testPairingSignatureHasNoDeviceHeader() throws {
        let headers = try RequestSigner(key: Fixture.key()).headers(method: "POST", path: "/api/pair", body: Data("{}".utf8), deviceId: nil)
        XCTAssertNil(headers[HeyaSignature.Header.device])
        XCTAssertEqual(Set(headers.keys), [HeyaSignature.Header.timestamp, HeyaSignature.Header.nonce, HeyaSignature.Header.signature])
    }

    func testBase64URLRoundTripAndRejectsOtherAlphabets() {
        for length in 0..<40 {
            let data = HeyaSignature.randomBytes(length)
            let text = Base64URL.encode(data)
            XCTAssertFalse(text.contains("=") || text.contains("+") || text.contains("/"))
            if length > 0 { XCTAssertEqual(Base64URL.decode(text), data) }
        }
        XCTAssertEqual(Base64URL.decode("YWI="), Data("ab".utf8), "padding is tolerated")
        XCTAssertNil(Base64URL.decode("YW+I"))
        XCTAssertNil(Base64URL.decode("a"))
        XCTAssertNil(Base64URL.decode(""))
    }
}

final class KeyFormatTests: XCTestCase {
    func testFixedPrivateKeyGivesOpenSSLsPublicKey() {
        // OpenSSL's public key in X9.63 form; CryptoKit must produce exactly these 65 bytes.
        XCTAssertEqual(Fixture.key().publicKeyX963.base64EncodedString(), Fixture.publicKeyBase64)
    }

    func testPublicKeyIsUncompressedX963InStandardBase64() {
        for key in [SoftwareDeviceKey(), Fixture.key()] {
            let x963 = key.publicKeyX963
            XCTAssertEqual(x963.count, 65)
            XCTAssertEqual(x963.first, 0x04)
            let text = x963.base64EncodedString()
            XCTAssertEqual(Data(base64Encoded: text), x963)
            XCTAssertFalse(text.contains("-") || text.contains("_"))
        }
    }

    func testFingerprintOfFixedKey() {
        XCTAssertEqual(Fingerprint.of(publicKeyX963: Data(base64Encoded: Fixture.publicKeyBase64)!), Fixture.fingerprint)
        XCTAssertEqual(Fingerprint.of(publicKeyX963: Fixture.key().publicKeyX963), Fixture.fingerprint)
    }

    func testFingerprintShape() {
        let fingerprint = Fingerprint.of(publicKeyX963: SoftwareDeviceKey().publicKeyX963)
        XCTAssertNotNil(fingerprint.range(of: "^[0-9A-F]{4}(-[0-9A-F]{4}){4}$", options: .regularExpression), fingerprint)
    }

    func testSoftwareKeyReloadsFromStoredForm() throws {
        let key = SoftwareDeviceKey()
        let stored = key.stored
        XCTAssertEqual(stored.kind, .software)
        let loaded = try DeviceKeys.load(stored)
        XCTAssertEqual(loaded.publicKeyX963, key.publicKeyX963)
        let message = Data("hello".utf8)
        let signature = try P256.Signing.ECDSASignature(derRepresentation: loaded.signature(for: message))
        XCTAssertTrue(try Fixture.publicKey(key.publicKeyX963).isValidSignature(signature, for: message))
    }

    func testSimulatorUsesSoftwareKey() throws {
        // No Secure Enclave on the simulator, so the default must fall back.
        let key = try DeviceKeys.generate()
        if !SecureEnclave.isAvailable { XCTAssertEqual(key.stored.kind, .software) }
    }
}
