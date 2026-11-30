import CryptoKit
import XCTest
@testable import Heya

/// The relay's encryption, byte for byte against heya-relay's shared test vectors.
final class RelayCryptoTests: XCTestCase {
    func testHostKeyAndIDMatchTheVectors() throws {
        let host = RelayVectors.hostKey
        XCTAssertEqual(hexString(host.publicKey.rawRepresentation), RelayVectors.hostPublic)
        XCTAssertEqual(RelayCrypto.hostID(hex(RelayVectors.hostPublic)), RelayVectors.hostId)
    }

    func testHandshakeAndFirstFramesMatchTheVectors() throws {
        let e = try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: hex(RelayVectors.clientEphemeralPrivate))
        let handshake = try RelayClientHandshake(hostPublicKey: hex(RelayVectors.hostPublic), ephemeral: e)
        XCTAssertEqual(hexString(handshake.hello), RelayVectors.clientHello)

        var session = try handshake.finish(hex(RelayVectors.hostHello))
        XCTAssertEqual(session.sendCounter, 0)
        XCTAssertEqual(session.recvCounter, 1, "the host's counter 0 went to the confirmation")
        XCTAssertEqual(hexString(try session.seal(hex(RelayVectors.c2hPlain))), RelayVectors.c2hCipher)
        XCTAssertEqual(hexString(try session.open(hex(RelayVectors.h2cCipher))), RelayVectors.h2cPlain)
        XCTAssertEqual(session.recvCounter, 2)
    }

    func testFakeHostReproducesTheVectorHostHello() throws {
        let f = try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: hex(RelayVectors.hostEphemeralPrivate))
        var accepted = try FakeHostHandshake.accept(host: RelayVectors.hostKey, hello: hex(RelayVectors.clientHello), ephemeral: f)
        XCTAssertEqual(hexString(accepted.reply), RelayVectors.hostHello)
        XCTAssertEqual(hexString(try accepted.session.open(hex(RelayVectors.c2hCipher))), RelayVectors.c2hPlain)
        XCTAssertEqual(hexString(try accepted.session.seal(hex(RelayVectors.h2cPlain))), RelayVectors.h2cCipher)
    }

    func testTamperedOrForeignHostHelloIsRefused() throws {
        let e = try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: hex(RelayVectors.clientEphemeralPrivate))
        let handshake = try RelayClientHandshake(hostPublicKey: hex(RelayVectors.hostPublic), ephemeral: e)
        var tampered = hex(RelayVectors.hostHello)
        tampered[tampered.count - 1] ^= 1
        XCTAssertThrowsError(try handshake.finish(tampered))
        XCTAssertThrowsError(try handshake.finish(hex(RelayVectors.hostHello).prefix(40)))

        // A relay posing as the host has a key of its own: its confirmation does not open.
        let impostor = Curve25519.KeyAgreement.PrivateKey()
        let forged = try FakeHostHandshake.accept(host: impostor, hello: handshake.hello)
        XCTAssertThrowsError(try handshake.finish(forged.reply)) { XCTAssertEqual($0 as? RelayError, .handshake) }
    }

    func testFramesOutOfOrderOrReplayedDoNotOpen() throws {
        let e = try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: hex(RelayVectors.clientEphemeralPrivate))
        var session = try RelayClientHandshake(hostPublicKey: hex(RelayVectors.hostPublic), ephemeral: e).finish(hex(RelayVectors.hostHello))
        _ = try session.open(hex(RelayVectors.h2cCipher))
        XCTAssertThrowsError(try session.open(hex(RelayVectors.h2cCipher)), "the same frame again is counter 2, not 1")
    }

    func testTunnelFrameLayout() {
        let frame = RelayFrame.make(RelayFrame.requestHead, stream: 1, Data("{}".utf8))
        XCTAssertEqual(hexString(frame), "10000000017b7d")
        let parsed = RelayFrame.parse(RelayFrame.make(RelayFrame.responseData, stream: 0x01020304, Data([9])))
        XCTAssertEqual(parsed?.kind, RelayFrame.responseData)
        XCTAssertEqual(parsed?.stream, 0x01020304)
        XCTAssertEqual(parsed?.body, Data([9]))
        XCTAssertNil(RelayFrame.parse(Data([0x20, 0, 0])))
    }
}

/// `RelayURLProtocol` and `RelayTransport` over a fake relay: no sockets, no network.
final class RelayTunnelTests: XCTestCase {
    private static var nextPort = 31000
    private var base = ""

    override func setUp() {
        Self.nextPort += 1
        base = "https://relay-test.invalid:\(Self.nextPort)"
    }

    override func tearDown() {
        RelayURLProtocol.unregister(URL(string: base)!)
    }

    func testSignedRequestRoundTripsThroughTheTunnel() async throws {
        let relay = FakeRelay { request in
            guard request.recorded.signatureValid(publicKey: Fixture.key().publicKeyX963) else {
                return .json("{\"error\":\"unauthorized\"}", status: 401)
            }
            if request.path.hasPrefix("/api/history") { return .json(historyJSON([], oldest: 0, watermark: 0)) }
            return .json("{\"deviceId\":\"dev-1\",\"name\":\"手机\",\"fingerprint\":\"F\",\"status\":\"active\"}")
        }
        let transport = vectorsTransport(relay)
        let client = relayClient(transport, base: base)
        let me = try await client.me()
        XCTAssertEqual(me.status, "active")

        let hello = try XCTUnwrap(relay.hellos.first)
        XCTAssertEqual(hello["t"] as? String, "hello")
        XCTAssertEqual(hello["v"] as? Int, 2)
        XCTAssertEqual(hello["device"] as? String, "d_phone")
        XCTAssertEqual(hello["host"] as? String, "d_mac")
        let challenge = try XCTUnwrap(relay.challenges.first)
        let sig = try XCTUnwrap((hello["sig"] as? String).flatMap { Data(base64Encoded: $0) })
        XCTAssertTrue(try P256.Signing.PublicKey(x963Representation: Fixture.key().publicKeyX963)
            .isValidSignature(.init(derRepresentation: sig), for: V2Dialer.challengeMessage(node: challenge.node, challenge: challenge.n)),
            "the hello signs the node's challenge with the device key")
        XCTAssertEqual(relay.current?.url.path, "/v2/client")

        let request = try XCTUnwrap(relay.requests.first)
        XCTAssertEqual(request.stream, 1)
        XCTAssertEqual(request.method, "GET")
        XCTAssertNotNil(request.header("X-Heya-Signature"))
        XCTAssertNil(request.header("Host"))

        // The next request goes on the same session, on the next stream.
        _ = try await client.history(before: 120, limit: 50)
        XCTAssertEqual(relay.dials, 1)
        XCTAssertEqual(relay.requests.last?.stream, 2)
        XCTAssertEqual(relay.requests.last?.path, "/api/history?before=120&limit=50")
    }

    /// The version check goes through the tunnel like any request: the Mac's own status answer lets the
    /// phone in, a status without apiMajor keeps it out, and a refused phone sends nothing else.
    func testVersionCheckGoesThroughTheTunnel() async throws {
        let relay = FakeRelay { request in
            guard request.recorded.signatureValid(publicKey: Fixture.key().publicKeyX963) else {
                return .json("{\"error\":\"unauthorized\"}", status: 401)
            }
            if request.path == "/api/status" { return .json("{\"apiMajor\":1,\"session\":null}") }
            return .json("{\"deviceId\":\"dev-1\",\"name\":\"手机\",\"fingerprint\":\"F\",\"status\":\"active\"}")
        }
        let client = relayClient(vectorsTransport(relay), base: base, checksAPIVersion: true)
        let me = try await client.me()
        XCTAssertEqual(me.status, "active")
        XCTAssertEqual(relay.requests.map(\.path), ["/api/status", "/api/me"])

        let old = FakeRelay { request in
            request.path == "/api/status" ? .json("{\"session\":null}") : .json("{\"status\":\"active\"}")
        }
        RelayURLProtocol.unregister(URL(string: base)!)
        let refused = relayClient(vectorsTransport(old), base: base, checksAPIVersion: true)
        do {
            _ = try await refused.me()
            XCTFail("a Mac without apiMajor must be refused")
        } catch let error as APIError {
            XCTAssertEqual(error, .incompatible(.backendTooOld))
        }
        XCTAssertEqual(old.requests.map(\.path), ["/api/status"])
    }

    func testLargeBodyGoesInChunksAndIsSignedAsSent() async throws {
        let relay = FakeRelay { request in
            guard request.recorded.signatureValid(publicKey: Fixture.key().publicKeyX963) else { return .error("invalid") }
            return .json("{\"id\":\"abc123\",\"mime\":\"image/jpeg\",\"size\":\(request.body.count)}", status: 201)
        }
        let transport = vectorsTransport(relay)
        let client = relayClient(transport, base: base)
        let picture = Data((0..<150_000).map { UInt8($0 % 251) })
        let uploaded = try await client.uploadAttachment(picture, mime: "image/jpeg")
        XCTAssertEqual(uploaded.size, 150_000)
        let request = try XCTUnwrap(relay.requests.first)
        XCTAssertEqual(request.body, picture)
        XCTAssertEqual(request.chunks, 3, "64 KiB at most per frame")
        XCTAssertEqual(request.header("Content-Type"), "image/jpeg")
    }

    func testErrorStatusComesBackAsAnAPIError() async throws {
        let relay = FakeRelay { _ in .json("{\"error\":\"revoked\"}", status: 403) }
        let client = relayClient(vectorsTransport(relay), base: base)
        do {
            _ = try await client.me()
            XCTFail("expected an error")
        } catch let error as APIError {
            XCTAssertTrue(error.isRevoked)
        }
    }

    func testHostErrorAndRefusalAreTransportErrors() async throws {
        let relay = FakeRelay { _ in .error("upstream") }
        let client = relayClient(vectorsTransport(relay), base: base)
        do {
            _ = try await client.me()
            XCTFail("expected an error")
        } catch let error as APIError {
            XCTAssertEqual(error, .transport(.cannotConnectToHost))
        }

        let offline = FakeRelay()
        offline.refusal = "host-offline"
        let transport = vectorsTransport(offline)
        RelayURLProtocol.unregister(URL(string: base)!)
        let other = relayClient(transport, base: base)
        do {
            _ = try await other.me()
            XCTFail("expected an error")
        } catch let error as APIError {
            XCTAssertEqual(error, .transport(.cannotConnectToHost))
        }
        let lastError = await transport.lastError
        XCTAssertEqual(lastError, .refused("host-offline"))
    }

    static let meJSON = "{\"deviceId\":\"dev-1\",\"name\":\"手机\",\"fingerprint\":\"F\",\"status\":\"active\"}"

    ///: heya restarting leaves the host offline for a second; the node is asked again, not given up on.
    func testHostOfflineForAMomentIsAskedAgainOnTheSameNode() async throws {
        let relay = FakeRelay { _ in .json(Self.meJSON) }
        relay.offlineHellos = 3
        let client = relayClient(vectorsTransport(relay), base: base)
        _ = try await client.me()
        XCTAssertEqual(relay.dials, 4)
    }

    ///: a read whose session ends before the answer goes once more on a new session, signed afresh (heya refuses
    /// a nonce twice); a write is not sent again.
    func testReadCutOffBySessionEndGoesAgainSignedAfresh() async throws {
        let relay = FakeRelay()
        let calls = LockedBox(0)
        relay.setHandler { [relay] _ in
            calls.mutate { $0 += 1 }
            if calls.value == 1 { relay.current?.close(); return .open(status: 200, headers: []) }
            return .json(Self.meJSON)
        }
        let client = relayClient(vectorsTransport(relay), base: base)
        _ = try await client.me()
        let nonces = relay.requests.map { $0.header("X-Heya-Nonce") }
        XCTAssertEqual(nonces.count, 2)
        XCTAssertNotEqual(nonces[0], nonces[1])
        XCTAssertEqual(relay.dials, 2)

        relay.setHandler { [relay] _ in relay.current?.close(); return .open(status: 200, headers: []) }
        let before = relay.requests.count
        do {
            _ = try await client.sendMessage(clientId: "c1", text: "hi")
            XCTFail("expected an error")
        } catch let error as APIError {
            XCTAssertEqual(error, .transport(.networkConnectionLost))
        }
        XCTAssertEqual(relay.requests.count, before + 1, "a write goes once")
    }

    func testEventStreamArrivesAsWrittenAndCancelsWhenClosed() async throws {
        let relay = FakeRelay { _ in .open(status: 200, headers: [["Content-Type", "text/event-stream"]]) }
        let transport = vectorsTransport(relay)
        let client = relayClient(transport, base: base)
        let bytes = try await client.openEvents(lastEventId: 41)
        let request = try XCTUnwrap(relay.requests.first)
        XCTAssertEqual(request.path, "/api/events")
        XCTAssertEqual(request.header("Last-Event-ID"), "41")
        XCTAssertEqual(request.header("Accept"), "text/event-stream")

        let socket = try XCTUnwrap(relay.current)
        socket.push(RelayFrame.responseData, stream: request.stream, Data("event: hello\ndata: {}\n\n".utf8))
        var lines = bytes.lines.makeAsyncIterator()
        let first = try await lines.next()
        XCTAssertEqual(first, "event: hello", "the first chunk arrives before the stream ends")
        socket.push(RelayFrame.responseData, stream: request.stream, Data("id: 42\ndata: {\"id\":42}\n\n".utf8))
        var next = try await lines.next()
        while next == "data: {}" || next == "" { next = try await lines.next() }
        XCTAssertEqual(next, "id: 42")

        // Dropping the stream sends 0x13 for it.
        bytes.task.cancel()
        let deadline = Date().addingTimeInterval(3)
        while relay.cancels.isEmpty && Date() < deadline { try await Task.sleep(nanoseconds: 10_000_000) }
        XCTAssertEqual(relay.cancels, [request.stream])
        XCTAssertFalse(socket.isClosed, "the session stays for other requests")
    }

    func testNextRequestDialsAgainAfterTheConnectionDrops() async throws {
        let relay = FakeRelay { request in .json("{\"deviceId\":\"dev-1\",\"name\":\"n\",\"fingerprint\":\"F\",\"status\":\"active\"}") }
        let transport = vectorsTransport(relay)
        let client = relayClient(transport, base: base)
        _ = try await client.me()
        XCTAssertEqual(relay.dials, 1)

        // The host went away (a standby Mac takes over with the same host key): the relay closes the client.
        relay.current?.close()
        try await Task.sleep(nanoseconds: 50_000_000)
        _ = try await client.me()
        XCTAssertEqual(relay.dials, 2)
        XCTAssertEqual(relay.requests.last?.stream, 1, "a new session numbers its streams from 1 again")
    }

    func testStreamOpenWhenTheConnectionDropsFails() async throws {
        let relay = FakeRelay { _ in .open(status: 200, headers: [["Content-Type", "text/event-stream"]]) }
        let client = relayClient(vectorsTransport(relay), base: base)
        let bytes = try await client.openEvents(lastEventId: nil)
        relay.current?.close()
        do {
            for try await _ in bytes {}
            XCTFail("expected the stream to fail")
        } catch {
            XCTAssertEqual((error as? URLError)?.code, .networkConnectionLost)
        }
    }

    func testStaleSessionIsReplacedOnTheNextRequest() async throws {
        let relay = FakeRelay()
        let transport = vectorsTransport(relay)
        let client = relayClient(transport, base: base)
        _ = try? await client.status()
        transport.markStale()
        _ = try? await client.status()
        XCTAssertEqual(relay.dials, 2)
        XCTAssertTrue(relay.sockets[0].isClosed)
    }

    func testMissedPongEndsTheSession() async throws {
        let relay = FakeRelay()
        let transport = vectorsTransport(relay, pingInterval: 0.05)
        let client = relayClient(transport, base: base)
        _ = try? await client.status()
        let socket = try XCTUnwrap(relay.current)
        try await Task.sleep(nanoseconds: 200_000_000)
        XCTAssertGreaterThan(socket.pings, 0)
        XCTAssertFalse(socket.isClosed)
        socket.failPings = true
        try await Task.sleep(nanoseconds: 200_000_000)
        XCTAssertTrue(socket.isClosed)
    }

    /// The trace keeps a request's shape, not what names a task or a file.
    func testTraceTemplateDropsNumbersQueriesAndLongSegments() {
        XCTAssertEqual(RelayTrace.template("/api/tasks/729?from=17"), "/api/tasks/:n")
        XCTAssertEqual(RelayTrace.template("/api/me"), "/api/me")
        XCTAssertEqual(RelayTrace.template("/api/attachments/3f2a9c1e0b7d4e5f8a6b2c1d0e9f8a7b.jpg"), "/api/attachments/:x")
        XCTAssertEqual(RelayTrace.template("/api/research/private-acquisition?from=17"), "/api/research/:x")
        XCTAssertEqual(RelayTrace.template("/api/tasks/729/seen"), "/api/tasks/:n/seen")
        XCTAssertEqual(RelayTrace.template("/"), "/")
    }
}
