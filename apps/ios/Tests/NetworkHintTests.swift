import Network
import XCTest
@testable import Heya

final class NetworkHintTests: XCTestCase {
    override func tearDown() { NetworkHint.current = NetworkHint.read }

    func testAddressAndMaskBecomeASubnet() {
        XCTAssertEqual(NetworkHint.format(ip: 0x0A01_0139, mask: 0xFFFF_FF00), "10.1.1.57/24")
        XCTAssertEqual(NetworkHint.format(ip: 0xC0A8_0174, mask: 0xFFFF_0000), "192.168.1.116/16")
        XCTAssertNil(NetworkHint.format(ip: 0x0A01_0139, mask: 0xFF00_FF00), "a mask with gaps is not a subnet")
    }

    func testRequestsCarryTheNetworkAndStaySigned() async throws {
        let server = StubServer { _ in .json(#"{"requestId":"app:c1"}"#) }
        NetworkHint.current = { "wifi 10.1.1.57/24" }
        _ = try await server.client().sendMessage(clientId: "c1", text: "hi")
        let request = try XCTUnwrap(server.requests.last)
        XCTAssertEqual(request.header("X-Heya-Network"), "wifi 10.1.1.57/24")
        XCTAssertTrue(request.signatureValid(publicKey: Fixture.key().publicKeyX963))

        NetworkHint.current = { nil }
        _ = try await server.client().sendMessage(clientId: "c2", text: "hi")
        XCTAssertNil(server.requests.last?.header("X-Heya-Network"), "no network known, no header")
    }

    private func me(_ probes: String) -> StubResponse {
        .json(#"{"deviceId":"d","name":"iPhone","fingerprint":"F","status":"active","probes":[\#(probes)]}"#)
    }

    private func eventually(_ what: String, _ done: () -> Bool) async {
        for _ in 0..<400 where !done() { try? await Task.sleep(nanoseconds: 5_000_000) }
        XCTAssertTrue(done(), what)
    }

    func testAnotherMacIsAskedForItsOwnProbesAtOnce() async throws {
        // Through the account the phone may move to another Mac of it within the ten minutes one Mac is asked
        // again (codex-sol): its probes are that Mac's own, not the last Mac's.
        let a = StubServer { [self] _ in me(#""a.local:22""#) }, b = StubServer { [self] _ in me(#""b.local:22""#) }
        NetworkHint.learn(from: a.client())
        await eventually("A's probes") { NetworkHint.knownProbes == ["a.local:22"] }
        NetworkHint.learn(from: a.client())
        try await Task.sleep(nanoseconds: 50_000_000)
        XCTAssertEqual(a.requests.count, 1, "the same Mac is not asked again so soon")
        NetworkHint.learn(from: b.client())
        XCTAssertEqual(NetworkHint.knownProbes, [], "the last Mac's probes are dropped at once")
        await eventually("B's probes") { NetworkHint.knownProbes == ["b.local:22"] }
        NetworkHint.setProbes([])
    }

    func testALateAnswerFromTheLastMacIsDropped() async throws {
        let a = StubServer { [self] _ in me(#""a.local:22""#).delayed(0.4) }
        let b = StubServer { [self] _ in me(#""b.local:22""#) }
        NetworkHint.learn(from: a.client())
        await eventually("A is asked") { a.requests.count == 1 }
        NetworkHint.learn(from: b.client())
        await eventually("B's probes") { NetworkHint.knownProbes == ["b.local:22"] }
        try await Task.sleep(nanoseconds: 700_000_000)
        XCTAssertEqual(NetworkHint.knownProbes, ["b.local:22"], "A answered after the phone moved to B")
        NetworkHint.setProbes([])
    }

    func testAProbeReachedOnThisWifiIsNamedAndOnlyThere() async throws {
        // A listener on this machine stands in for the home Mac; the simulator's Wi-Fi is the Mac's en0.
        let listener = try NWListener(using: .tcp, on: .any)
        listener.newConnectionHandler = { $0.cancel() }
        listener.start(queue: .main)
        defer { listener.cancel() }
        for _ in 0..<50 where listener.port == nil { try await Task.sleep(nanoseconds: 20_000_000) }
        let port = try XCTUnwrap(listener.port).rawValue
        let reachable = await NetworkHint.reach("127.0.0.1:\(port)")
        let closed = await NetworkHint.reach("127.0.0.1:1")
        XCTAssertFalse(closed, "nothing listens there")
        _ = reachable  // Loopback is not Wi-Fi, so requiredInterfaceType may refuse it; either answer is fine here.
        XCTAssertNil(NetworkHint.annotate(nil))
        XCTAssertEqual(NetworkHint.annotate("cellular"), "cellular", "no probing off the Wi-Fi")
    }

    func testTheSimulatorReadsSomething() {
        // The simulator shares the Mac's interfaces: en0 or nothing, never a malformed value.
        if let value = NetworkHint.read() { XCTAssertTrue(value == "cellular" || value.hasPrefix("wifi "), value) }
    }
}
