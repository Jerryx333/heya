import XCTest
@testable import Heya

/// The widget and the share extension reach the Mac through the Heya account: the relay
/// to the Mac the app used last (the old pairing was taken out).
final class MacLinkTests: XCTestCase {
    private static let tasksJSON = "{\"tasks\":[]}"

    private func env(_ secrets: MemorySecretStore, _ relay: FakeRelay) -> MacLink.Environment {
        var env = MacLink.Environment()
        env.secrets = secrets
        env.nodes = [CloudNode(id: "cn", api: "https://cn.test")!, CloudNode(id: "intl", api: "https://intl.test")!]
        env.region = "cn"
        env.relaySocket = relay.factory
        env.firstWait = 1
        env.patientWait = 1
        return env
    }

    private func signIn(_ secrets: MemorySecretStore, pinned: Bool) throws {
        let store = CloudStore(secrets: secrets)
        try store.saveSession(CloudSession(account: "u_acc", device: "d_phone", name: "iPhone", who: "a***@qq.com", key: Fixture.key().stored))
        if pinned {
            var hosts = CloudHosts()
            hosts.pins["d_mac"] = HostPin(hostKey: hex(RelayVectors.hostPublic), name: "test-mac", pinnedAt: Date())
            hosts.selected = "d_mac"
            try store.saveHosts(hosts)
        }
    }

    func testSignedInItGoesThroughTheRelayToTheMacUsedLast() async throws {
        let secrets = MemorySecretStore()
        try signIn(secrets, pinned: true)
        let relay = FakeRelay { r in
            guard r.recorded.signatureValid(publicKey: Fixture.key().publicKeyX963), r.header("X-Heya-Device") == "d_phone" else {
                return .json(#"{"error":"unauthorized"}"#, status: 401)
            }
            return .json(r.path == "/api/status" ? #"{"apiMajor":1}"# : Self.tasksJSON)
        }
        guard case let .success(link) = MacLink.open(env(secrets, relay)) else { return XCTFail("no link") }
        let tasks = try await link.client.tasks()
        await link.close()
        XCTAssertTrue(tasks.isEmpty)
        XCTAssertEqual(relay.requests.map(\.path), ["/api/status", "/api/tasks"])
        XCTAssertEqual(relay.hellos.first?["host"] as? String, "d_mac")
        XCTAssertEqual(relay.hellos.first?["device"] as? String, "d_phone")
    }

    func testSignedInWithNoMacYetSaysSo() throws {
        let secrets = MemorySecretStore()
        try signIn(secrets, pinned: false)
        guard case .failure(.noMac) = MacLink.open(env(secrets, FakeRelay())) else { return XCTFail("a link without a Mac") }
        XCTAssertEqual(MacLink.Missing.noMac.advice, "先打开 Heya，连上你的 Mac 一次。")
    }

    func testNotSignedInAsksToSignIn() {
        guard case .failure(.signedOut) = MacLink.open(env(MemorySecretStore(), FakeRelay())) else { return XCTFail("a link") }
        XCTAssertEqual(MacLink.Missing.signedOut.advice, "先打开 Heya 登录 Heya 账号。")
    }

    // codex-sol 第四轮: two links to the same Mac (the share sheet opened twice): closing one leaves the other working.
    func testClosingOneLinkLeavesAnotherToTheSameMacWorking() async throws {
        let secrets = MemorySecretStore()
        try signIn(secrets, pinned: true)
        let relay = FakeRelay { r in .json(r.path == "/api/status" ? #"{"apiMajor":1}"# : Self.tasksJSON) }
        guard case let .success(a) = MacLink.open(env(secrets, relay)),
              case let .success(b) = MacLink.open(env(secrets, relay)) else { return XCTFail("no link") }
        await a.close()
        let tasks = try await b.client.tasks()
        await b.close()
        XCTAssertTrue(tasks.isEmpty)
    }

    // codex-sol 第四轮: out of the account, or the Mac's key changed, is said so, not "is Heya on on the Mac".
    func testOutOfTheAccountIsSaidSo() async throws {
        let secrets = MemorySecretStore()
        try signIn(secrets, pinned: true)
        let relay = FakeRelay { _ in .json(Self.tasksJSON) }
        relay.refusal = "revoked"
        guard case let .success(link) = MacLink.open(env(secrets, relay)) else { return XCTFail("no link") }
        do {
            _ = try await link.client.tasks()
            XCTFail("sent while out of the account")
        } catch {
            XCTAssertEqual(ShareSender.reason(error), "这台手机已被移出 Heya 账号，打开 Heya 重新登录")
            XCTAssertTrue(MacLink.isOut(error), "the widget shows 还没连上 Mac, not old tasks")
        }
        await link.close()
        XCTAssertTrue(relay.requests.isEmpty)
    }

    // codex-sol 第四轮 /: the relay lists another key for the pinned Mac: nothing is sent, and it says why.
    func testAnotherKeyForTheMacSendsNothing() async throws {
        let secrets = MemorySecretStore()
        try signIn(secrets, pinned: true)
        let relay = FakeRelay { _ in .json(Self.tasksJSON) }
        relay.v2Hosts = "[{\"id\":\"d_mac\",\"name\":\"test-mac\",\"hostKey\":\"\(Data(repeating: 9, count: 32).base64EncodedString())\",\"online\":true}]"
        guard case let .success(link) = MacLink.open(env(secrets, relay)) else { return XCTFail("no link") }
        do {
            _ = try await link.client.tasks()
            XCTFail("sent to another key")
        } catch {
            XCTAssertEqual(ShareSender.reason(error), "这台 Mac 的钥匙变了，没有连。打开 Heya 看看")
        }
        await link.close()
        XCTAssertTrue(relay.requests.isEmpty)
    }
}
