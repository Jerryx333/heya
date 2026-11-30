import CryptoKit
import Foundation

/// The end-to-end session between Heya and heya over the relay (heya-relay `docs/protocol.md`「第二层」): an X25519
/// handshake in the manner of Noise NK (the client knows the host's static key from the pairing string), then
/// AES-256-GCM frames with a counter nonce, one counter each way. Mirrors heya-relay's `e2e/crypto.go`.
enum RelayCrypto {
    static let clientHello: UInt8 = 0x01
    static let hostHello: UInt8 = 0x02
    static let cipher: UInt8 = 0x03

    static let label = Data("heya-relay-v1".utf8)
    static let keyInfo = Data("heya-relay-v1 keys".utf8)
    static let confirm = Data("heya-relay-v1 ok".utf8)

    /// The host's routing name: the first 16 bytes of the SHA-256 of its 32-byte public key, base64url, no padding.
    static func hostID(_ hostPublicKey: Data) -> String {
        Base64URL.encode(Data(SHA256.hash(data: hostPublicKey).prefix(16)))
    }

    /// 4 zero bytes ‖ the counter as 8 big-endian bytes.
    static func nonce(_ counter: UInt64) -> AES.GCM.Nonce {
        var bytes = Data(count: 4)
        withUnsafeBytes(of: counter.bigEndian) { bytes.append(contentsOf: $0) }
        return try! AES.GCM.Nonce(data: bytes)
    }

    /// `X25519(own, peer)`; a low-order peer key (an all-zero result) is refused, as Go's `ecdh` does.
    static func dh(_ own: Curve25519.KeyAgreement.PrivateKey, _ peer: Data) throws -> Data {
        guard peer.count == 32, let key = try? Curve25519.KeyAgreement.PublicKey(rawRepresentation: peer),
              let shared = try? own.sharedSecretFromKeyAgreement(with: key) else {
            throw RelayError.handshake
        }
        let bytes = shared.withUnsafeBytes { Data($0) }
        guard bytes.contains(where: { $0 != 0 }) else { throw RelayError.handshake }
        return bytes
    }

    /// `th = SHA-256(label ‖ S_pub ‖ e_pub ‖ f_pub)`; `okm = HKDF-SHA256(dh1 ‖ dh2, salt: th, info, 64)`.
    static func derive(dh1: Data, dh2: Data, hostPub: Data, ePub: Data, fPub: Data) -> (c2h: SymmetricKey, h2c: SymmetricKey) {
        var th = SHA256()
        th.update(data: label)
        th.update(data: hostPub)
        th.update(data: ePub)
        th.update(data: fPub)
        let salt = Data(th.finalize())
        let okm = HKDF<SHA256>.deriveKey(inputKeyMaterial: SymmetricKey(data: dh1 + dh2), salt: salt, info: keyInfo,
                                         outputByteCount: 64)
        let bytes = okm.withUnsafeBytes { Data($0) }
        return (SymmetricKey(data: bytes.prefix(32)), SymmetricKey(data: bytes.suffix(32)))
    }

    static func seal(_ plain: Data, key: SymmetricKey, counter: UInt64) -> Data {
        let box = try! AES.GCM.seal(plain, using: key, nonce: nonce(counter))
        return box.ciphertext + box.tag
    }

    static func open(_ sealed: Data, key: SymmetricKey, counter: UInt64) throws -> Data {
        guard sealed.count >= 16 else { throw RelayError.decrypt }
        let sealed = Data(sealed)
        guard let box = try? AES.GCM.SealedBox(nonce: nonce(counter), ciphertext: sealed.prefix(sealed.count - 16),
                                               tag: sealed.suffix(16)),
              let plain = try? AES.GCM.open(box, using: key) else {
            throw RelayError.decrypt
        }
        return plain
    }
}

/// One established session: a key and a counter for each direction.
struct RelaySession {
    private let sendKey: SymmetricKey
    private let recvKey: SymmetricKey
    private(set) var sendCounter: UInt64
    private(set) var recvCounter: UInt64

    init(sendKey: SymmetricKey, recvKey: SymmetricKey, sendCounter: UInt64 = 0, recvCounter: UInt64 = 0) {
        self.sendKey = sendKey
        self.recvKey = recvKey
        self.sendCounter = sendCounter
        self.recvCounter = recvCounter
    }

    /// One plaintext frame → the `0x03` payload.
    mutating func seal(_ plain: Data) throws -> Data {
        guard sendCounter != .max else { throw RelayError.decrypt }
        let out = Data([RelayCrypto.cipher]) + RelayCrypto.seal(plain, key: sendKey, counter: sendCounter)
        sendCounter += 1
        return out
    }

    /// One `0x03` payload → its plaintext. Any failure ends the session.
    mutating func open(_ payload: Data) throws -> Data {
        let payload = Data(payload)
        guard payload.first == RelayCrypto.cipher, recvCounter != .max else { throw RelayError.decrypt }
        let plain = try RelayCrypto.open(payload.dropFirst(), key: recvKey, counter: recvCounter)
        recvCounter += 1
        return plain
    }
}

/// The client's half of the handshake. The ephemeral key can be given for tests (the shared test vectors).
struct RelayClientHandshake {
    let hostPublicKey: Data
    private let ephemeral: Curve25519.KeyAgreement.PrivateKey
    /// Send this first: `0x01 ‖ e_pub`.
    let hello: Data

    init(hostPublicKey: Data, ephemeral: Curve25519.KeyAgreement.PrivateKey = .init()) throws {
        guard hostPublicKey.count == 32 else { throw RelayError.handshake }
        self.hostPublicKey = Data(hostPublicKey)
        self.ephemeral = ephemeral
        hello = Data([RelayCrypto.clientHello]) + ephemeral.publicKey.rawRepresentation
    }

    /// Checks the host's `0x02 ‖ f_pub ‖ AEAD(k_h2c, 0, "heya-relay-v1 ok")`: only the holder of the host's private
    /// key can have computed `dh1`, so the relay cannot pose as the host.
    func finish(_ reply: Data) throws -> RelaySession {
        let reply = Data(reply)
        guard reply.count >= 1 + 32 + 16, reply.first == RelayCrypto.hostHello else { throw RelayError.handshake }
        let fPub = reply.subdata(in: 1..<33)
        let dh1 = try RelayCrypto.dh(ephemeral, hostPublicKey)
        let dh2 = try RelayCrypto.dh(ephemeral, fPub)
        let keys = RelayCrypto.derive(dh1: dh1, dh2: dh2, hostPub: hostPublicKey, ePub: ephemeral.publicKey.rawRepresentation, fPub: fPub)
        guard let got = try? RelayCrypto.open(reply.subdata(in: 33..<reply.count), key: keys.h2c, counter: 0),
              got == RelayCrypto.confirm else {
            throw RelayError.handshake
        }
        return RelaySession(sendKey: keys.c2h, recvKey: keys.h2c, sendCounter: 0, recvCounter: 1)
    }
}

/// What can go wrong on the relay path. None of these carry tokens, keys or content.
enum RelayError: Error, Equatable {
    /// The relay turned the client away: `unauthorized`, `host-offline`, `limit`, `invalid`, …
    case refused(String)
    /// The connection is gone (or was never there).
    case closed
    case handshake
    case decrypt
    /// The host answered `0x23`: `upstream` (heya not reachable on the Mac) or `invalid`.
    case host(String)
    case timedOut
    /// v2: this device was removed from the account (hello refused `revoked`, or the session closed with 4003).
    case revoked
    /// v2: the relay lists a host key for this Mac other than the one checked with the six digits.
    case hostKeyChanged
}
