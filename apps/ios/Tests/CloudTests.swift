import CryptoKit
import Foundation
import XCTest
@testable import Heya

/// The Heya account path: the cloud API and its two nodes, the v2 relay hello, the six digits, and the
/// sign-in → check → chat → out flow. All offline: nodes are `StubServer`s, the relay a `FakeRelay`.
@MainActor
final class CloudTests: XCTestCase {
    private var keep: [AnyObject] = []
    /// The tasks' records on disk, one folder per test.
    private lazy var recordsDir: URL = {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("cloud-records-" + UUID().uuidString, isDirectory: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: url) }
        return url
    }()
    private lazy var records = TaskRecords(directory: recordsDir)
    private static let keptTask = Data(#"{"task":{"id":3,"title":"t","status":"idle"},"timeline":[{"kind":"report","at":1,"text":"r"}]}"#.utf8)

    override func tearDown() {
        keep = []
        UserDefaults.standard.removeObject(forKey: AppModel.lastCloudHostKey)
        super.tearDown()
    }

    private static let hostKeyB64 = hex(RelayVectors.hostPublic).base64EncodedString()
    private static let hostsJSON = "{\"hosts\":[{\"id\":\"d_mac\",\"kind\":\"host\",\"name\":\"test-mac\",\"hostKey\":\"\(hostKeyB64)\",\"online\":true}]}"

    private func node(_ id: String, _ server: StubServer) -> CloudNode {
        CloudNode(id: id, api: server.baseURL.absoluteString)!
    }

    private func client(_ nodes: [CloudNode], session: URLSession, region: String = "cn", wait: TimeInterval = 1) -> CloudClient {
        CloudClient(order: NodeOrder(nodes: nodes, region: region), session: session, wait: wait)
    }

    // MARK: Signing, nodes

    func testCloudNodeConfiguration() {
        let defaults = ["https://heya.hiyinni.cn", "https://relay.hiyinni.com"]
        let configured = Bundle.main.object(forInfoDictionaryKey: "HeyaCloudNodes") as? String
        XCTAssertNotNil(configured)
        XCTAssertEqual(CloudNodes.builtin, CloudNodes.parse(configured ?? ""))
        XCTAssertEqual(CloudNodes.parse("cn=\(defaults[0]),intl=\(defaults[1])").map(\.api.absoluteString), defaults)
        XCTAssertEqual(CloudNodes.parse("cn=https://self.example.com").map(\.api.absoluteString), ["https://self.example.com"])
        XCTAssertTrue(CloudNodes.parse("off").isEmpty)
    }

    func testSignedCallNamesTheNodeAndVerifies() async throws {
        let cn = StubServer { _ in .json(Self.hostsJSON) }
        let key = Fixture.key()
        let api = client([node("cn", cn)], session: cn.session)
        let hosts = try await api.hosts(CloudSigner(device: "d_phone", key: key))
        XCTAssertEqual(hosts.map(\.id), ["d_mac"])
        XCTAssertEqual(hosts.first?.hostKey, hex(RelayVectors.hostPublic))

        let r = try XCTUnwrap(cn.requests.first)
        XCTAssertEqual(r.header("X-Heya-Device"), "d_phone")
        let ts = try XCTUnwrap(r.header("X-Heya-Timestamp")), nonce = try XCTUnwrap(r.header("X-Heya-Nonce"))
        let sig = try XCTUnwrap(r.header("X-Heya-Signature").flatMap { Data(base64Encoded: $0) })
        let text = CloudClient.signedString(node: "cn", method: "GET", path: "/v1/hosts", timestamp: ts, nonce: nonce, body: Data())
        let pub = try Fixture.publicKey(key.publicKeyX963)
        XCTAssertTrue(pub.isValidSignature(try P256.Signing.ECDSASignature(derRepresentation: sig), for: text))
        // Signed for cn, it is not good on intl.
        let other = CloudClient.signedString(node: "intl", method: "GET", path: "/v1/hosts", timestamp: ts, nonce: nonce, body: Data())
        XCTAssertFalse(pub.isValidSignature(try P256.Signing.ECDSASignature(derRepresentation: sig), for: other))
        XCTAssertTrue(nonce.count >= 16 && nonce.count <= 64)
    }

    func testANodeThatDoesNotAnswerHandsTheCallToTheOther() async throws {
        let cn = StubServer { _ in .offline() }
        let intl = StubServer { _ in .json(Self.hostsJSON) }
        let api = client([node("cn", cn), node("intl", intl)], session: cn.session)
        let hosts = try await api.hosts(CloudSigner(device: "d_phone", key: Fixture.key()))
        XCTAssertEqual(hosts.count, 1)
        XCTAssertEqual(api.order.lastAnswered, "intl")
        // The node that answered goes first next time.
        _ = try await api.hosts(CloudSigner(device: "d_phone", key: Fixture.key()))
        XCTAssertEqual(cn.requests.count, 1)
        XCTAssertEqual(intl.requests.count, 2)
    }

    func testASlowNodeIsLeftAfterTheWait() async throws {
        let cn = StubServer { _ in StubResponse.json(Self.hostsJSON).delayed(5) }
        let intl = StubServer { _ in .json(Self.hostsJSON) }
        let api = client([node("cn", cn), node("intl", intl)], session: cn.session, wait: 0.3)
        let started = Date()
        _ = try await api.hosts(CloudSigner(device: "d_phone", key: Fixture.key()))
        XCTAssertLessThan(Date().timeIntervalSince(started), 3)
        XCTAssertEqual(api.order.lastAnswered, "intl")
    }

    func testGatewayAndUnauthorizedMoveOnARefusalDoesNot() async throws {
        let cn = StubServer { _ in .error(503, "starting") }
        let intl = StubServer { _ in .json(Self.hostsJSON) }
        let api = client([node("cn", cn), node("intl", intl)], session: cn.session)
        _ = try await api.hosts(CloudSigner(device: "d_phone", key: Fixture.key()))
        XCTAssertEqual(intl.requests.count, 1)

        // A device signed in on intl a second ago is not on cn yet: cn's 401 goes on to intl.
        cn.setHandler { _ in .error(401, "unauthorized") }
        let fresh = client([node("cn", cn), node("intl", intl)], session: cn.session)
        _ = try await fresh.hosts(CloudSigner(device: "d_phone", key: Fixture.key()))
        XCTAssertEqual(intl.requests.count, 2)

        // revoked is an answer: the other node has the same roster.
        cn.setHandler { _ in .error(403, "revoked") }
        let third = client([node("cn", cn), node("intl", intl)], session: cn.session)
        do {
            _ = try await third.hosts(CloudSigner(device: "d_phone", key: Fixture.key()))
            XCTFail("expected revoked")
        } catch let e as CloudError {
            XCTAssertEqual(e.code, "revoked")
        }
        XCTAssertEqual(intl.requests.count, 2)
    }

    func testSignInFinishesOnTheNodeItBeganOn() async throws {
        let cn = StubServer { r in
            r.target == "/v1/auth/code/start" ? .json("{\"flow\":\"f_1\",\"resend\":60}") : .offline()
        }
        let intl = StubServer { _ in .json("{\"account\":\"u_x\",\"device\":\"d_x\"}") }
        let api = client([node("cn", cn), node("intl", intl)], session: cn.session)
        let flow = try await api.startCode(email: " a@qq.com ")
        XCTAssertEqual(flow.node.id, "cn")
        XCTAssertEqual(cn.requests.first?.json?["to"] as? String, "a@qq.com")
        do {
            _ = try await api.finishCode(flow, code: "123456", name: "iPhone", key: Fixture.key())
            XCTFail("expected cn to be unreachable")
        } catch {
            XCTAssertEqual(error as? CloudFailure, .unreachable)
        }
        XCTAssertTrue(intl.requests.isEmpty)

        // The finish binds the flow to the key.
        cn.setHandler { _ in .json("{\"account\":\"u_x\",\"device\":\"d_x\",\"new\":true}") }
        let login = try await api.finishCode(flow, code: "123456", name: "iPhone", key: Fixture.key())
        XCTAssertEqual(login.device, "d_x")
        let body = try XCTUnwrap(cn.requests.last?.json)
        let device = try XCTUnwrap(body["device"] as? [String: Any])
        XCTAssertEqual(device["kind"] as? String, "client")
        XCTAssertEqual(device["key"] as? String, Fixture.publicKeyBase64)
        let sig = try XCTUnwrap((body["sig"] as? String).flatMap { Data(base64Encoded: $0) })
        let pub = try Fixture.publicKey(Fixture.key().publicKeyX963)
        XCTAssertTrue(pub.isValidSignature(try P256.Signing.ECDSASignature(derRepresentation: sig),
                                           for: CloudClient.joinMessage(flow: "f_1", key: Fixture.key().publicKeyX963)))
    }

    func testGoogleIsOfferedOnCnThroughIntl() throws {
        // As the live cn node answers (2026-11-10): Google is only under via.
        let cn = try JSONDecoder().decode(LoginMethods.self, from: Data("{\"methods\":[\"email\",\"github\"],\"node\":\"cn\",\"via\":{\"google\":\"intl\"}}".utf8))
        XCTAssertEqual(cn.offered, ["email", "github", "google"])
        let intl = try JSONDecoder().decode(LoginMethods.self, from: Data("{\"methods\":[\"email\",\"github\",\"google\"],\"node\":\"intl\",\"via\":{}}".utf8))
        XCTAssertEqual(intl.offered, ["email", "github", "google"])
    }

    func testOAuthLinkReadsOnlyANodesAnswer() throws {
        XCTAssertEqual(try OAuthLink.result(URL(string: "heya://login/?r=abc")!), "abc")
        XCTAssertEqual(try OAuthLink.result(URL(string: "heya://login?r=xyz")!), "xyz")
        XCTAssertThrowsError(try OAuthLink.result(URL(string: "heya://login?error=provider")!)) {
            XCTAssertEqual(($0 as? CloudError)?.code, "provider")
        }
        XCTAssertThrowsError(try OAuthLink.result(URL(string: "heya://login?error=click%20here")!)) {
            XCTAssertEqual($0 as? CloudFailure, .unreadable)
        }
        XCTAssertThrowsError(try OAuthLink.result(URL(string: "heya://elsewhere?r=abc")!))
        XCTAssertThrowsError(try OAuthLink.result(URL(string: "https://login?r=abc")!))
    }

    // MARK: v2 relay

    private func dialer(_ relay: FakeRelay, nodes: [String] = ["cn", "intl"], hostKey: Data = hex(RelayVectors.hostPublic),
                        key: DeviceKey = Fixture.key()) -> V2Dialer {
        let order = NodeOrder(nodes: nodes.map { CloudNode(id: $0, api: "https://\($0).test")! }, region: nodes[0])
        return V2Dialer(order: order, device: "d_phone", key: key, host: "d_mac", hostKey: hostKey, firstWait: 0.3, patientWait: 0.5,
                        backoff: [0, 0], sleep: { _ in })
    }

    private func me(_ relay: FakeRelay, _ dialer: V2Dialer, onRefusal: (@Sendable (RelayError) -> Void)? = nil) async throws -> MeProbe.Answer {
        let transport = RelayTransport(dialer: dialer, makeSocket: relay.factory, onRefusal: onRefusal)
        keep.append(transport)
        return try await MeProbe(transport: transport, device: "d_phone", signer: RequestSigner(key: Fixture.key()), timeout: 3).me()
    }

    private static let pendingMe = "{\"deviceId\":\"d_phone\",\"name\":\"iPhone\",\"fingerprint\":\"F\",\"status\":\"pending\"}"
    private static let activeMe = "{\"deviceId\":\"d_phone\",\"name\":\"iPhone\",\"fingerprint\":\"F\",\"status\":\"active\"}"

    func testV2HelloSignsTheChallengeForItsNodeAndTheTunnelIsSigned() async throws {
        let relay = FakeRelay { r in
            r.recorded.signatureValid(publicKey: Fixture.key().publicKeyX963) && r.header("X-Heya-Device") == "d_phone"
                ? .json(Self.pendingMe) : .json("{\"error\":\"unauthorized\"}", status: 401)
        }
        let answer = try await me(relay, dialer(relay))
        guard case let .me(found) = answer else { return XCTFail("\(answer)") }
        XCTAssertEqual(found.status, "pending")
        let hello = try XCTUnwrap(relay.hellos.first)
        XCTAssertEqual(hello["v"] as? Int, 2)
        XCTAssertEqual(hello["device"] as? String, "d_phone")
        XCTAssertEqual(hello["host"] as? String, "d_mac")
        let challenge = try XCTUnwrap(relay.challenges.first)
        XCTAssertEqual(challenge.node, "cn")
        let sig = try XCTUnwrap((hello["sig"] as? String).flatMap { Data(base64Encoded: $0) })
        let pub = try Fixture.publicKey(Fixture.key().publicKeyX963)
        XCTAssertTrue(pub.isValidSignature(try P256.Signing.ECDSASignature(derRepresentation: sig),
                                           for: V2Dialer.challengeMessage(node: "cn", challenge: challenge.n)))
        XCTAssertEqual(relay.current?.url.absoluteString, "wss://cn.test/v2/client")
        XCTAssertEqual(relay.requests.map(\.path), ["/api/me"])
    }

    func testV2WillNotTalkToAnotherHostKey() async throws {
        let relay = FakeRelay { _ in .json(Self.activeMe) }
        let heard = LockedBox<[RelayError]>([])
        do {
            _ = try await me(relay, dialer(relay, hostKey: Data(repeating: 9, count: 32))) { error in heard.mutate { $0.append(error) } }
            XCTFail("expected hostKeyChanged")
        } catch {
            XCTAssertEqual(error as? RelayError, .hostKeyChanged)
        }
        XCTAssertEqual(heard.value, [.hostKeyChanged])
        XCTAssertTrue(relay.requests.isEmpty, "nothing goes to a host whose key is not the checked one")
    }

    func testV2LeavesAStalledNodeAndKeepsTheOneThatWorked() async throws {
        let relay = FakeRelay { _ in .json(Self.pendingMe) }
        relay.silentHosts = ["cn.test"]
        let d = dialer(relay)
        _ = try await me(relay, d)
        XCTAssertEqual(relay.current?.url.host, "intl.test")
        XCTAssertEqual(d.order.lastAnswered, "intl")
        // The stalled node's socket does not stay open behind the session.
        await eventually { relay.sockets.filter { $0.url.host == "cn.test" }.allSatisfy(\.isClosed) }
        XCTAssertEqual(d.rounds(reconnect: true), [0.5, 0.5, 0.5])
        XCTAssertEqual(d.rounds(reconnect: false), [0.3, 0.5])
    }

    ///: a phone set to mainland China in Jakarta went through cn (350 ms each way) though intl was 25 ms away.
    func testV2TheFasterNodeCarriesTheSessionAndTheSlowerOneIsClosed() async throws {
        let relay = FakeRelay { _ in .json(Self.pendingMe) }
        relay.slowHosts = ["cn.test": 0.8]
        let d = dialer(relay)
        XCTAssertEqual(d.order.current().first?.id, "cn", "the region's node starts first")
        let started = Date()
        _ = try await me(relay, d)
        XCTAssertLessThan(Date().timeIntervalSince(started), 0.7, "not held up by the far node")
        XCTAssertEqual(d.order.lastAnswered, "intl")
        XCTAssertEqual(d.order.current().first?.id, "intl", "and starts first next time, for the account calls too")
        XCTAssertTrue(relay.requests.count == 1)
        // cn finishes its hello late; that connection is closed, not kept as a second session.
        try await Task.sleep(nanoseconds: 1_000_000_000)
        XCTAssertTrue(relay.sockets.filter { $0.url.host == "cn.test" }.allSatisfy(\.isClosed))
        XCTAssertFalse(try XCTUnwrap(relay.sockets.first { $0.url.host == "intl.test" }).isClosed)
    }

    /// codex-sol: the losing node stuck in the handshake after `ready` is closed when the race is won, not
    /// left open until its own timeout.
    func testV2TheLoserStuckInTheHandshakeIsClosedAtOnce() async throws {
        let relay = FakeRelay { _ in .json(Self.pendingMe) }
        relay.stuckHandshakes = ["cn.test"]
        var d = dialer(relay)
        d.firstWait = 10
        d.patientWait = 10
        _ = try await me(relay, d)
        XCTAssertEqual(relay.current?.url.host, "intl.test")
        await eventually(timeout: 1) { relay.sockets.filter { $0.url.host == "cn.test" }.allSatisfy(\.isClosed) }
    }

    func testV2ANodeThatAnswersWithinTheStaggerIsTheOnlyOneDialled() async throws {
        let relay = FakeRelay { _ in .json(Self.pendingMe) }
        let d = dialer(relay)
        _ = try await me(relay, d)
        try await Task.sleep(nanoseconds: 400_000_000)
        XCTAssertEqual(relay.sockets.map { $0.url.host }, ["cn.test"], "a phone in China never touches the other node")
    }

    func testV2NodeWithoutTheMacOrTheDeviceYetMovesOn() async throws {
        let relay = FakeRelay { _ in .json(Self.pendingMe) }
        relay.refusals = ["cn.test": "host-offline"]
        _ = try await me(relay, dialer(relay))
        XCTAssertEqual(relay.current?.url.host, "intl.test")

        let fresh = FakeRelay { _ in .json(Self.pendingMe) }
        fresh.refusals = ["cn.test": "unauthorized"]
        _ = try await me(fresh, dialer(fresh))
        XCTAssertEqual(fresh.current?.url.host, "intl.test")
    }

    func testV2RevokedStopsAtOnceAndIsHeard() async throws {
        let relay = FakeRelay { _ in .json(Self.pendingMe) }
        relay.refusal = "revoked"
        let heard = LockedBox<[RelayError]>([])
        do {
            _ = try await me(relay, dialer(relay)) { error in heard.mutate { $0.append(error) } }
            XCTFail("expected revoked")
        } catch {
            XCTAssertEqual(error as? RelayError, .revoked)
        }
        XCTAssertEqual(relay.dials, 1, "revoked is not tried on the other node")
        XCTAssertEqual(heard.value, [.revoked])
    }

    func testKickedDuringASessionIsHeard() async throws {
        let relay = FakeRelay { _ in .json(Self.pendingMe) }
        let heard = LockedBox<[RelayError]>([])
        _ = try await me(relay, dialer(relay)) { error in heard.mutate { $0.append(error) } }
        relay.current?.kick()
        await eventually { heard.value == [.revoked] }
    }

    // MARK: The whole path

    private struct World {
        let cn: StubServer
        let intl: StubServer
        let relay: FakeRelay
        let secrets: MemorySecretStore
        /// What both nodes answer by default; a test may wrap it for one node.
        let handler: (RecordedRequest) -> StubResponse
        /// Device-code polls that still answer "pending" before the code counts as approved.
        var pendingPolls = LockedBox(1)
    }

    private func world() -> World {
        let pendingPolls = LockedBox(1)
        let cloudHandler: (RecordedRequest) -> StubResponse = { r in
            switch r.target {
            case "/v1/auth/device/start":
                return .json("{\"deviceCode\":\"dc_secret\",\"userCode\":\"WXYZ-2345\",\"expiresIn\":600,\"interval\":1}")
            case "/v1/auth/device/poll":
                var left = 0
                pendingPolls.mutate { left = $0; $0 = max(0, $0 - 1) }
                return left > 0 ? .error(428, "pending") : .json("{\"account\":\"u_acc\",\"device\":\"d_phone\"}")
            case "/v1/auth/methods": return .json("{\"node\":\"cn\",\"methods\":[\"email\",\"github\",\"google\"],\"via\":{\"google\":\"intl\"}}")
            case "/v1/auth/code/start": return .json("{\"flow\":\"f_1\",\"resend\":60}")
            case "/v1/auth/code/finish": return .json("{\"account\":\"u_acc\",\"device\":\"d_phone\",\"new\":true}")
            case "/v1/hosts": return .json(Self.hostsJSON)
            case "/v1/account": return .json("{\"account\":\"u_acc\",\"device\":\"d_phone\"}")
            case "/v1/devices": return .json("{\"devices\":[{\"id\":\"d_phone\",\"kind\":\"client\",\"name\":\"iPhone\",\"self\":true},{\"id\":\"d_mac\",\"kind\":\"host\",\"name\":\"test-mac\"}]}")
            default: return .error(404, "not-found")
            }
        }
        let cn = StubServer(handler: cloudHandler)
        let intl = StubServer(handler: cloudHandler)
        let relay = FakeRelay { r in
            if r.path == "/api/status" { return .json(#"{"apiMajor":1}"#) }
            if r.path == "/api/me" { return .json(Self.activeMe) }
            if r.path.hasPrefix("/api/history") { return .json(historyJSON([], oldest: 0, watermark: 0)) }
            return .json("{}")
        }
        relay.nodeIDs = [FakeRelay.place(cn.baseURL): "cn", FakeRelay.place(intl.baseURL): "intl"]
        return World(cn: cn, intl: intl, relay: relay, secrets: MemorySecretStore(), handler: cloudHandler, pendingPolls: pendingPolls)
    }

    /// `shared`: one keychain for what the old pairing left and the account, as in the app.
    private func environment(_ w: World, shared: MemorySecretStore? = nil, firstWait: TimeInterval = 1,
                             places: @escaping (APIClient) -> Void = { _ in }) -> AppEnvironment {
        var env = AppEnvironment()
        env.learnPlaces = places
        env.secrets = shared ?? MemorySecretStore()
        env.outbox = MemoryOutboxStore()
        env.drafts = MemoryDraftStore()
        env.taskRecords = records
        env.cloud.secrets = shared ?? w.secrets
        env.cloud.nodes = [node("cn", w.cn), node("intl", w.intl)]
        env.cloud.region = "cn"
        env.cloud.session = w.cn.session
        env.cloud.wait = 1
        env.cloud.relaySocket = w.relay.factory
        env.cloud.firstWait = firstWait
        env.cloud.patientWait = 1
        env.cloud.useSecureEnclave = false
        env.cloud.sleep = { _ in try await Task.sleep(nanoseconds: 1_000_000) }
        return env
    }

    private func app(_ w: World, shared: MemorySecretStore? = nil, firstWait: TimeInterval = 1,
                     places: @escaping (APIClient) -> Void = { _ in }) -> AppModel {
        let model = AppModel(environment: environment(w, shared: shared, firstWait: firstWait, places: places))
        keep.append(model)
        model.start()
        return model
    }

    /// Signs in with an email code; one Mac in the account, so it connects at once.
    private func signIn(_ model: AppModel) async {
        model.cloud.email = "a@qq.com"
        await model.cloud.sendCode()
        model.cloud.code = "123456"
        await model.cloud.finishCode()
    }

    func testTheAccountChatLearnsPlacesLikeThePairedOne() async throws {
        //  was wired to the old pairing only: through the account the phone never asked which computers tell
        // where it is, and circle crossings kept while offline waited for the next crossing.
        let w = world()
        var asked: [URL] = []
        let model = app(w, places: { asked.append($0.baseURL) })
        await signIn(model)
        await eventually { if case .cloudChat = model.phase { return true }; return false }
        XCTAssertEqual(asked.count, 1, "when the chat starts")
        XCTAssertEqual(asked.first, model.chat?.client.baseURL, "through the client the chat uses")
        model.scenePhaseChanged(active: false)
        model.scenePhaseChanged(active: true)
        XCTAssertEqual(asked.count, 2, "and each time the app comes back")
    }

    func testEmailSignInGoesStraightToTheChat() async throws {
        //  (老板照 Ikaga 定): signing in to the account is enough; no allowing on the Mac, no six digits.
        let w = world()
        let model = app(w)
        await signIn(model)
        await eventually { if case .cloudChat = model.phase { return true }; return false }
        guard case let .cloudChat(link) = model.phase else { return XCTFail("\(model.phase)") }
        let session = try XCTUnwrap(model.cloud.session)
        XCTAssertEqual(session.device, "d_phone")
        XCTAssertEqual(session.who, "a***@qq.com")
        let finish = try XCTUnwrap(w.cn.requests.first { $0.target == "/v1/auth/code/finish" })
        XCTAssertEqual((finish.json?["device"] as? [String: Any])?["platform"] as? String, "ios", "the Mac counts it as an iPhone")
        XCTAssertEqual(link.host, "d_mac")
        XCTAssertNotNil(model.chat)
        // The Mac's key as the account lists it is pinned the first time.
        XCTAssertEqual(CloudStore(secrets: w.secrets).loadHosts().pins["d_mac"]?.hostKey, hex(RelayVectors.hostPublic))
        await eventually { w.relay.requests.contains { $0.path.hasPrefix("/api/history") } }
        XCTAssertTrue(w.relay.requests.allSatisfy { $0.header("X-Heya-Device") == "d_phone" })

        // Opened again: straight to that Mac.
        let again = app(w)
        XCTAssertEqual(again.phase, .cloudChat(link))
    }


    func testChoosingAnotherMacDiscardsLateVersionCheck() async throws {
        let w = world()
        let second = HostInfo(id: "d_second", name: "second Mac", hostKey: hex(RelayVectors.hostPublic), online: true)
        w.relay.v2Hosts = "[{\"id\":\"d_mac\",\"hostKey\":\"\(Self.hostKeyB64)\",\"online\":true},{\"id\":\"d_second\",\"hostKey\":\"\(Self.hostKeyB64)\",\"online\":true}]"
        w.relay.setHandler { _ in .open(status: 200, headers: [["Content-Type", "application/json"]]) }
        let model = app(w)
        await signIn(model)
        await eventually { w.relay.requests.count == 1 }
        let oldChat = try XCTUnwrap(model.chat)
        let oldSocket = try XCTUnwrap(w.relay.current)
        let oldStatus = try XCTUnwrap(w.relay.requests.first)
        XCTAssertEqual(oldStatus.path, "/api/status")

        w.relay.setHandler { _ in .json(#"{"apiMajor":2}"#) }
        model.cloud.choose(second)
        await eventually { model.chat?.connection == .incompatible(.appTooOld) }
        oldSocket.push(RelayFrame.responseData, stream: oldStatus.stream, Data(#"{"apiMajor":1}"#.utf8))
        oldSocket.push(RelayFrame.responseEnd, stream: oldStatus.stream)
        do {
            try await oldChat.client.checkAPIVersion()
            XCTFail("the previous client's check must be retired")
        } catch {
            XCTAssertTrue(error is CancellationError)
        }
        XCTAssertEqual(model.chat?.macName, "second Mac")
        XCTAssertEqual(model.chat?.connection, .incompatible(.appTooOld))
        XCTAssertTrue(w.relay.requests.allSatisfy { $0.path == "/api/status" })
        model.chat?.stop()
    }


    // MARK: Ways to sign in, two accounts made one

    func testSignInOfferingAMergeAsksAndYesMergesOnThatNode() async throws {
        // GitHub vouches for an address another account signs in with: the sign-in lands, then asks.
        let w = world()
        let offer = "{\"account\":\"u_acc\",\"device\":\"d_phone\",\"new\":false,\"merge\":{\"token\":\"m_1\",\"identities\":[\"a***@corp.com\"],\"devices\":[{\"kind\":\"host\",\"name\":\"Ann 的 Mac\"}]}}"
        w.cn.setHandler { r in
            switch r.target {
            case "/v1/auth/code/finish": return .json(offer)
            case "/v1/account/merge": return .json("{\"account\":\"u_old\"}")
            case "/v1/account": return .json("{\"account\":\"u_old\",\"device\":\"d_phone\",\"logins\":[{\"kind\":\"email\",\"display\":\"a***@qq.com\"},{\"kind\":\"github\",\"display\":\"github: ann\"}]}")
            default: return w.handler(r)
            }
        }
        let model = app(w)
        await signIn(model)
        let asked = try XCTUnwrap(model.cloud.mergeOffer)
        XCTAssertEqual(asked.node?.id, "cn", "the offer lives on the node that made it")
        XCTAssertTrue(CloudMergeAlert.message(asked).contains("Ann 的 Mac"))
        try await model.cloud.answerMerge(true)
        XCTAssertNil(model.cloud.mergeOffer)
        let merge = try XCTUnwrap(w.cn.requests.first { $0.target == "/v1/account/merge" })
        XCTAssertEqual(merge.json?["token"] as? String, "m_1")
        XCTAssertEqual(merge.header("X-Heya-Device"), "d_phone", "said yes by the device the offer is bound to")
        XCTAssertTrue(w.intl.requests.allSatisfy { $0.target != "/v1/account/merge" })
        XCTAssertEqual(model.cloud.session?.account, "u_old")
        XCTAssertEqual(CloudStore(secrets: w.secrets).loadSession()?.0.account, "u_old", "kept for next time")
        XCTAssertEqual(model.cloud.account?.methods.map(\.kind), ["email", "github"])
    }

    func testNoLeavesBothAccounts() async throws {
        let w = world()
        w.cn.setHandler { r in
            r.target == "/v1/auth/code/finish"
                ? .json("{\"account\":\"u_acc\",\"device\":\"d_phone\",\"merge\":{\"token\":\"m_1\"}}")
                : w.handler(r)
        }
        let model = app(w)
        await signIn(model)
        XCTAssertNotNil(model.cloud.mergeOffer)
        try await model.cloud.answerMerge(false)
        XCTAssertNil(model.cloud.mergeOffer)
        XCTAssertFalse(w.cn.requests.contains { $0.target == "/v1/account/merge" })
        XCTAssertEqual(model.cloud.session?.account, "u_acc")
    }

    func testAddingAnEmailThatIsAnotherAccountsOffersTheMerge() async throws {
        let w = world()
        w.cn.setHandler { r in
            switch r.target {
            case "/v1/identities/code/start": return .json("{\"flow\":\"f_link\",\"resend\":60}")
            case "/v1/identities/code/finish":
                return .json("{\"linked\":false,\"merge\":{\"token\":\"m_2\",\"identities\":[\"github: ann\"]}}")
            default: return w.handler(r)
            }
        }
        let model = app(w)
        await signIn(model)
        try await model.cloud.linkEmail(" b@corp.com ")
        let start = try XCTUnwrap(w.cn.requests.first { $0.target == "/v1/identities/code/start" })
        XCTAssertEqual(start.json?["to"] as? String, "b@corp.com")
        XCTAssertEqual(start.header("X-Heya-Device"), "d_phone", "only a signed-in device adds a way in")
        let added = try await model.cloud.finishLinkEmail(code: "123456")
        XCTAssertFalse(added)
        XCTAssertNil(model.cloud.linkFlow)
        XCTAssertEqual(model.cloud.mergeOffer?.token, "m_2")
        XCTAssertEqual(model.cloud.mergeOffer?.node?.id, "cn")
    }

    func testMergeOnlyGitHubsAddressBroughtTakesAMailedCode() async throws {
        // 评审：GitHub 的 verified 可能是以前的主人；合并要当场发到那个邮箱的验证码。
        let w = world()
        let offer = "{\"account\":\"u_gh\",\"device\":\"d_phone\",\"new\":true,\"merge\":{\"token\":\"m_3\",\"identities\":[\"a***@corp.com\"],\"codeTo\":\"a***@corp.com\"}}"
        w.cn.setHandler { r in
            switch r.target {
            case "/v1/auth/code/finish": return .json(offer)
            case "/v1/account/merge":
                if r.json?["code"] == nil { return .json("{\"codeTo\":\"a***@corp.com\"}", status: 202) }
                return r.json?["code"] as? String == "123456" ? .json("{\"account\":\"u_old\"}") : .error(400, "bad-code")
            case "/v1/account": return .json("{\"account\":\"u_old\",\"device\":\"d_phone\"}")
            default: return w.handler(r)
            }
        }
        let model = app(w)
        await signIn(model)
        let asked = try XCTUnwrap(model.cloud.mergeOffer)
        XCTAssertEqual(asked.codeTo, "a***@corp.com")
        XCTAssertTrue(CloudMergeAlert.message(asked).contains(L.cloud.mergeCodeNeeded("a***@corp.com")))
        let first = try await model.cloud.answerMerge(true)
        XCTAssertFalse(first, "the first yes only mails the code")
        XCTAssertEqual(model.cloud.mergeSentTo, "a***@corp.com")
        XCTAssertEqual(model.cloud.session?.account, "u_gh")
        do {
            try await model.cloud.answerMerge(true, code: "000000")
            XCTFail("a wrong code merged")
        } catch let e as CloudError {
            XCTAssertEqual(e.code, "bad-code")
        }
        XCTAssertNotNil(model.cloud.mergeOffer, "a wrong code leaves the offer to try again")
        let merged = try await model.cloud.answerMerge(true, code: "123456")
        XCTAssertTrue(merged)
        XCTAssertNil(model.cloud.mergeOffer)
        XCTAssertEqual(model.cloud.session?.account, "u_old")
        let asks = w.cn.requests.filter { $0.target == "/v1/account/merge" }
        XCTAssertEqual(asks.map { $0.json?["code"] as? String }, [nil, "000000", "123456"])
    }

    func testGitHubsAddressIsOnlySuggestedThenAddedByCode() async throws {
        let w = world()
        w.cn.setHandler { r in
            switch r.target {
            case "/v1/auth/code/finish": return .json("{\"account\":\"u_gh\",\"device\":\"d_phone\",\"suggestEmail\":\"ann@corp.com\"}")
            case "/v1/identities/code/start": return .json("{\"flow\":\"f_s\",\"resend\":60}")
            default: return w.handler(r)
            }
        }
        let model = app(w)
        await signIn(model)
        XCTAssertEqual(model.cloud.suggestEmail, "ann@corp.com")
        try await model.cloud.addSuggestedEmail()
        XCTAssertNil(model.cloud.suggestEmail)
        XCTAssertEqual(model.cloud.linkFlow?.to, "ann@corp.com")
        let start = try XCTUnwrap(w.cn.requests.first { $0.target == "/v1/identities/code/start" })
        XCTAssertEqual(start.json?["to"] as? String, "ann@corp.com")
    }

    func testOldNodesNoContentMeansTheAddressIsAdded() async throws {
        // A node from before  answers the code finish with 204 and no body.
        let w = world()
        w.cn.setHandler { r in
            switch r.target {
            case "/v1/identities/code/start": return .json("{\"flow\":\"f_old\",\"resend\":60}")
            case "/v1/identities/code/finish": return StubResponse(status: 204, headers: [:], chunks: [])
            default: return w.handler(r)
            }
        }
        let model = app(w)
        await signIn(model)
        try await model.cloud.linkEmail("b@corp.com")
        let added = try await model.cloud.finishLinkEmail(code: "123456")
        XCTAssertTrue(added)
        XCTAssertNil(model.cloud.mergeOffer)
    }

    func testGitHubWhoseAddressHasAnAccountIsToldToUseTheEmail() async throws {
        // 复审 A：新 GitHub 账号照样要邀请码；它的主邮箱已有账号时，节点回 use-email。
        let w = world()
        w.cn.setHandler { r in r.target == "/v1/auth/code/finish" ? .error(403, "use-email") : w.handler(r) }
        let model = app(w)
        await signIn(model)
        XCTAssertNil(model.cloud.session)
        XCTAssertEqual(CloudError.describe(CloudError(status: 403, code: "use-email")), L.cloud.useEmail)
        XCTAssertEqual(model.cloud.error, L.cloud.useEmail)
    }

    func testOldNodeIdentitiesReadAsMethods() {
        let account = CloudAccount(account: "u", identities: ["a***@qq.com", "github: ann", "138****1234"], device: "d")
        XCTAssertEqual(account.methods, [LoginMethod(kind: "email", display: "a***@qq.com"), LoginMethod(kind: "github", display: "ann"),
                                         LoginMethod(kind: "phone", display: "138****1234")])
    }

    // MARK: No list of Macs

    func testPickUsesAnyMacThatIsOn() {
        let key = Data(repeating: 1, count: 32), other = Data(repeating: 2, count: 32)
        let off = HostInfo(id: "d_a", name: "A", hostKey: key, online: false)
        let on = HostInfo(id: "d_b", name: "B", hostKey: key, online: true)
        let checked = HostInfo(id: "d_c", name: "C", hostKey: key, online: true)
        let changed = HostInfo(id: "d_d", name: "D", hostKey: other, online: true)
        let pins = ["d_c": HostPin(hostKey: key, name: "C", pinnedAt: Date()), "d_d": HostPin(hostKey: key, name: "D", pinnedAt: Date())]
        XCTAssertEqual(CloudModel.pick([off, on], saved: CloudHosts(pins: [:]), skip: [])?.id, "d_b")
        XCTAssertNil(CloudModel.pick([off], saved: CloudHosts(pins: [:]), skip: []))
        XCTAssertEqual(CloudModel.pick([on, checked], saved: CloudHosts(pins: pins), skip: [])?.id, "d_c", "a checked Mac first")
        XCTAssertEqual(CloudModel.pick([on, checked], saved: CloudHosts(pins: pins, selected: "d_b"), skip: [])?.id, "d_b", "the one used last first")
        XCTAssertEqual(CloudModel.pick([changed, on], saved: CloudHosts(pins: pins), skip: [])?.id, "d_b", "never one whose key changed")
        XCTAssertNil(CloudModel.pick([on], saved: CloudHosts(pins: [:]), skip: ["d_b"]), "not one left this session")
    }

    func testAMacThatRefusedIsNotPickedAgainOnItsOwn() async throws {
        let w = world()
        let model = app(w)
        w.relay.setHandler { _ in .json("{\"error\":\"revoked\"}", status: 403) }
        await signIn(model)
        await eventually { model.cloud.stage == .hosts }
        model.cloud.scenePhaseChanged(active: true, stale: false)
        try await Task.sleep(nanoseconds: 300_000_000)
        XCTAssertEqual(model.cloud.stage, .hosts, "the Mac that just refused is not picked again on its own")
        w.relay.setHandler { r in
            r.path == "/api/status" ? .json(#"{"apiMajor":1}"#) : .json(historyJSON([], oldest: 0, watermark: 0))
        }
        await model.cloud.reconnect()
        await eventually { if case .cloudChat = model.phase { return true }; return false }
    }

    // MARK: Review (codex-sol)

    /// Review 1: signing out while the relay has not answered yet ends that dial; nothing goes out later.
    func testSigningOutEndsADialStillUnderWay() async throws {
        let w = world()
        w.relay.silentHosts = [FakeRelay.place(w.cn.baseURL), FakeRelay.place(w.intl.baseURL)]
        let model = app(w, firstWait: 30)
        await signIn(model)
        await eventually { w.relay.dials >= 1 }
        model.cloud.handle(.revoked)
        await eventually(timeout: 2) { w.relay.sockets.allSatisfy(\.isClosed) }
    }

    /// Review 2: a Mac that starts answering /api/me and never finishes does not hold the probe past its timeout.
    func testProbeGivesUpOnAnAnswerThatNeverEnds() async throws {
        let relay = FakeRelay { _ in .open(status: 200, headers: [["Content-Type", "application/json"]]) }
        let transport = RelayTransport(dialer: dialer(relay), makeSocket: relay.factory)
        keep.append(transport)
        keep.append(relay)
        let probe = MeProbe(transport: transport, device: "d_phone", signer: RequestSigner(key: Fixture.key()), timeout: 0.3)
        let started = Date()
        do {
            _ = try await probe.me()
            XCTFail("expected a timeout")
        } catch {
            XCTAssertEqual(error as? RelayError, .timedOut)
        }
        XCTAssertLessThan(Date().timeIntervalSince(started), 2)
    }

    /// Review 4: heya says revoked and the account cannot be asked: the pin is not thrown away on a guess.
    func testUnknownAccountKeepsThePin() async throws {
        let w = world()
        let model = app(w)
        await signIn(model)
        await eventually { w.relay.requests.contains { $0.path.hasPrefix("/api/history") } }
        w.cn.setHandler { _ in .offline() }
        w.intl.setHandler { _ in .offline() }
        model.cloud.handle(.heyaRefused("d_mac"))
        await eventually { model.cloud.stage == .hosts }
        XCTAssertNotNil(CloudStore(secrets: w.secrets).loadHosts().pins["d_mac"])
        XCTAssertNotNil(model.cloud.session)
    }

    /// Review 5: a late answer about Mac A does not end what came after (signed out meanwhile).
    func testALateRefusalDoesNotUndoSigningOut() async throws {
        let w = world()
        let model = app(w)
        await signIn(model)
        w.cn.setHandler { r in r.target == "/v1/account" ? StubResponse.json("{\"account\":\"u_acc\",\"device\":\"d_phone\"}").delayed(0.5) : .json("{}") }
        model.cloud.handle(.heyaRefused("d_mac"))
        model.cloud.handle(.revoked)
        XCTAssertEqual(model.cloud.stage, .login)
        try await Task.sleep(nanoseconds: 900_000_000)
        XCTAssertEqual(model.cloud.stage, .login)
        XCTAssertNil(model.cloud.hostsError)
    }

    /// Review 6: renaming or removing answered with revoked signs out here too.
    func testRevokedOnRenameSignsOut() async throws {
        let w = world()
        let model = app(w)
        await signIn(model)
        w.cn.setHandler { _ in .error(403, "revoked") }
        w.intl.setHandler { _ in .error(403, "revoked") }
        do { try await model.cloud.rename("d_mac", to: "x") } catch {}
        XCTAssertEqual(model.cloud.stage, .login)
        XCTAssertNil(model.cloud.session)
    }

    func testRemovedFromTheAccountGoesBackToSignInAndBurnsTheKey() async throws {
        let w = world()
        let model = app(w)
        await signIn(model)
        await eventually { w.relay.requests.contains { $0.path.hasPrefix("/api/history") } }

        w.relay.current?.kick()
        await eventually { model.phase == .cloud && model.cloud.stage == .login }
        XCTAssertNil(model.chat)
        XCTAssertNotNil(model.cloud.notice)
        XCTAssertNil(CloudStore(secrets: w.secrets).loadSession())
        XCTAssertTrue(w.secrets.values.isEmpty, "the session, its key and the pins are gone")
    }

    func testTheMacSayingNoForgetsItButKeepsTheAccount() async throws {
        let w = world()
        let model = app(w)
        await signIn(model)
        // Kept while connected (signing in to a Mac not used last starts clean), then that Mac says no.
        await eventually { model.chat != nil }
        records.keep(3, data: Self.keptTask)
        XCTAssertNotNil(TaskRecords(directory: recordsDir).detail(3))
        w.relay.setHandler { _ in .json("{\"error\":\"revoked\"}", status: 403) }
        w.relay.current?.kick()
        await eventually { model.cloud.stage == .hosts }
        XCTAssertNotNil(model.cloud.hostsError)
        // Removed on that Mac: what the phone kept of its tasks goes.
        XCTAssertNil(TaskRecords(directory: recordsDir).detail(3))
        XCTAssertNotNil(model.cloud.session, "still signed in: only that Mac said no")
        XCTAssertTrue(w.cn.requests.contains { $0.target == "/v1/account" } || w.intl.requests.contains { $0.target == "/v1/account" })
    }

    func testSigningOutRemovesThisPhoneFromTheAccount() async throws {
        let w = world()
        let model = app(w)
        await signIn(model)
        // The tasks' records kept on this phone go too ( acceptance 4).
        XCTAssertTrue(model.chat?.taskRecords === records)
        records.keep(3, data: Self.keptTask)
        XCTAssertTrue(FileManager.default.fileExists(atPath: recordsDir.appendingPathComponent("3.json").path))
        await model.cloud.signOut()
        XCTAssertEqual(model.cloud.stage, .login)
        XCTAssertNil(records.detail(3))
        XCTAssertEqual(records.kept, [])
        XCTAssertFalse(FileManager.default.fileExists(atPath: recordsDir.path), "gone from disk")
        let delete = (w.cn.requests + w.intl.requests).first { $0.method == "DELETE" }
        XCTAssertEqual(delete?.target, "/v1/devices/d_phone")
        XCTAssertTrue(w.secrets.values.isEmpty)
    }

    func testAKeyKeptFromAnUnfinishedSignInIsUsedAgain() async throws {
        let w = world()
        w.cn.setHandler { r in
            r.target == "/v1/auth/code/start" ? .json("{\"flow\":\"f_1\",\"resend\":60}") : .error(500, "boom")
        }
        let model = app(w)
        model.cloud.email = "a@qq.com"
        await model.cloud.sendCode()
        model.cloud.code = "123456"
        await model.cloud.finishCode()
        XCTAssertNotNil(model.cloud.error)
        let first = try XCTUnwrap(w.cn.requests.last?.json?["device"] as? [String: Any])["key"] as? String
        await model.cloud.finishCode()
        let second = try XCTUnwrap(w.cn.requests.last?.json?["device"] as? [String: Any])["key"] as? String
        XCTAssertEqual(first, second, "a retried finish is the same device, not a second one left in the account")
    }

    /// SwiftUI can build models it then throws away: a rebuilt `RootView` made a new one each time, each opened an
    /// event stream of its own and sent the queue again. Building a model talks to nobody and clears nothing;
    /// `start()` does, once (was on the old pairing's path, AppModelTests).
    func testOnlyTheStartedModelTalksToTheMac() async throws {
        let w = world()
        let first = app(w)
        await signIn(first)
        await eventually { if case .cloudChat = first.phase { return true }; return false }
        // The first model's own dial may land late under load: count from after it.
        await eventually { w.relay.dials >= 1 }
        first.chat?.stop()
        try await Task.sleep(nanoseconds: 300_000_000)
        let dials = w.relay.dials
        let shared = w.secrets
        try shared.write(Data("x".utf8), account: "pairing")
        let env = environment(w, shared: shared)
        let strays = (0..<3).map { _ in AppModel(environment: env) }
        try await Task.sleep(nanoseconds: 200_000_000)
        XCTAssertTrue(strays.allSatisfy { $0.chat == nil })
        XCTAssertEqual(w.relay.dials, dials, "an unstarted model dials nobody")
        XCTAssertNotNil(shared.values["pairing"], "nor clears anything")
        let model = AppModel(environment: env)
        keep.append(model)
        model.start()
        model.start()
        await eventually { if case .cloudChat = model.phase { return true }; return false }
        try await Task.sleep(nanoseconds: 200_000_000)
        XCTAssertEqual(w.relay.dials, dials + 1, "one start, one dial")
    }

    func testTheHomePageNamesTheMacNotTheRelaysAddress() async {
        let w = world()
        let model = app(w)
        await signIn(model)
        await eventually { if case .cloudChat = model.phase { return true }; return false }
        XCTAssertEqual(model.chat?.macName, "test-mac")
    }

    // MARK: Approving a new device from this phone

    private static let askingJSON = "{\"device\":\"d_new\",\"kind\":\"client\",\"platform\":\"ios\",\"name\":\"Ann 的 iPhone\"}"

    /// Signed in, then the code lives on intl alone (it began there): cn does not know it.
    private func approvalWorld(intlApproves device: String = "d_new") async -> (World, AppModel, LockedBox<[String]>) {
        let w = world()
        let model = app(w)
        await signIn(model)
        await eventually { if case .cloudChat = model.phase { return true }; return false }
        let approved = LockedBox<[String]>([])
        let base = w.handler
        w.intl.setHandler { r in
            switch r.target {
            case "/v1/auth/device/show":
                return (r.json?["userCode"] as? String) == "WXYZ-2345" ? .json(Self.askingJSON) : .error(410, "flow-gone")
            case "/v1/auth/device/approve":
                approved.mutate { $0.append(r.json?["userCode"] as? String ?? "") }
                return .json("{\"device\":\"\(device)\"}")
            default: return base(r)
            }
        }
        return (w, model, approved)
    }

    func testTheAccountPageApprovesANewDeviceOnTheNodeThatHasTheCode() async throws {
        let (w, model, approved) = await approvalWorld()
        let approval = try await model.cloud.showApproval(" wxyz-2345 ")
        let (asking, node) = (approval.asking, approval.node)
        XCTAssertEqual(asking.name, "Ann 的 iPhone")
        XCTAssertEqual(asking.kindWord, "iPhone")
        XCTAssertEqual(node.id, "intl")
        XCTAssertEqual(approved.value, [], "showing lets nobody in")
        let show = try XCTUnwrap(w.intl.requests.last { $0.target == "/v1/auth/device/show" })
        XCTAssertEqual(show.request.value(forHTTPHeaderField: "X-Heya-Device"), "d_phone", "signed as this phone")
        try await model.cloud.approve(approval)
        XCTAssertEqual(approved.value, ["WXYZ-2345"])
        XCTAssertFalse(w.cn.requests.contains { $0.target == "/v1/auth/device/approve" }, "approved where the code is")
    }

    // codex-sol 第五轮: the code box changed while 查看 was on its way: 批准 lets in the device shown, with the
    // code that showed it, not whatever the box says by then.
    func testApprovingUsesTheCodeThatShowedTheDevice() async throws {
        let (_, model, approved) = await approvalWorld()
        let approval = try await model.cloud.showApproval("wxyz-2345")
        XCTAssertEqual(approval.code, "WXYZ-2345", "the code is held with the device shown")
        try await model.cloud.approve(approval)
        XCTAssertEqual(approved.value, ["WXYZ-2345"], "only the code shown is approved")
    }

    func testAnApprovalForAnotherDeviceThanTheOneShownIsRefused() async throws {
        let (_, model, _) = await approvalWorld(intlApproves: "d_other")
        let approval = try await model.cloud.showApproval("WXYZ-2345")
        do {
            try await model.cloud.approve(approval)
            XCTFail("approved another device")
        } catch {
            XCTAssertEqual(CloudClient.describeApproval(error), "这个码换了设备，没有批准。在新设备上重新拿一个码。")
        }
    }

    func testAWrongCodeAndANodeNotAnsweringAreToldApart() async throws {
        let (w, model, _) = await approvalWorld()
        do {
            _ = try await model.cloud.showApproval("AAAA-BBBB")
            XCTFail("a wrong code shown")
        } catch {
            XCTAssertEqual(CloudClient.describeApproval(error), "这个码不对，或者过期了（10 分钟内有效）。在新设备上重新拿一个码。")
        }
        // intl, which has the code, does not answer: that is not a wrong code.
        w.intl.setHandler { _ in .error(503, "unavailable") }
        do {
            _ = try await model.cloud.showApproval("WXYZ-2345")
            XCTFail("shown with intl down")
        } catch {
            XCTAssertEqual(CloudClient.describeApproval(error), "有服务器没连上，这个码可能就在它那里。看看网络，过一会儿再试。")
        }
    }

    func testANewPhoneSignsInByAMacsApproval() async throws {
        //: a code to type on a Mac signed in to Heya; signed in once it is approved.
        let w = world()
        let model = app(w)
        XCTAssertEqual(model.phase, .cloud)
        model.cloud.signInByApproval()
        await eventually { model.cloud.deviceCode != nil || model.cloud.session != nil }
        await eventually { if case .cloudChat = model.phase { return true }; return false }
        XCTAssertEqual(model.cloud.session?.device, "d_phone")
        XCTAssertNil(model.cloud.deviceCode)
        let start = try XCTUnwrap(w.cn.requests.first { $0.target == "/v1/auth/device/start" })
        let device = try XCTUnwrap(start.json?["device"] as? [String: Any])
        XCTAssertEqual(device["platform"] as? String, "ios")
        XCTAssertEqual(device["kind"] as? String, "client")
        // The signature is over the device-code message with this phone's key.
        let key = try XCTUnwrap(Data(base64Encoded: try XCTUnwrap(device["key"] as? String)))
        let sig = try XCTUnwrap(Data(base64Encoded: try XCTUnwrap(start.json?["sig"] as? String)))
        let pub = try P256.Signing.PublicKey(x963Representation: key)
        XCTAssertTrue(pub.isValidSignature(try P256.Signing.ECDSASignature(derRepresentation: sig), for: CloudClient.deviceCodeMessage(key: key)))
        XCTAssertGreaterThanOrEqual(w.cn.requests.filter { $0.target == "/v1/auth/device/poll" }.count, 2, "it waited while pending")
    }

    func testACancelledApprovalIsNotSavedWhenItsLoginArrivesLate() async throws {
        // codex-sol 第三轮: the approval's answer comes after 取消: it is dropped, not saved as a sign-in.
        let w = world()
        let polled = LockedBox(false)
        let release = DispatchSemaphore(value: 0)
        w.cn.setHandler { r in
            switch r.target {
            case "/v1/auth/device/start":
                return .json("{\"deviceCode\":\"dc_secret\",\"userCode\":\"WXYZ-2345\",\"expiresIn\":600,\"interval\":1}")
            case "/v1/auth/device/poll":
                polled.set(true)
                release.wait()
                return .json("{\"account\":\"u_acc\",\"device\":\"d_phone\"}")
            default: return .error(404, "not-found")
            }
        }
        let model = app(w)
        model.cloud.signInByApproval()
        await eventually { polled.value }
        model.cloud.cancelApproval()
        release.signal()
        try await Task.sleep(nanoseconds: 300_000_000)
        XCTAssertNil(model.cloud.session)
        XCTAssertNil(CloudStore(secrets: w.secrets).loadSession())
        XCTAssertEqual(model.phase, .cloud)
    }

    func testALinkOpenedBeforeTheMacIsReachedIsOpenedOnceItIs() async throws {
        // codex-sol 第三轮: a widget row or a Bark link that opens the app cold waits for the chat.
        let w = world()
        let first = app(w)
        await signIn(first)
        await eventually { if case .cloudChat = first.phase { return true }; return false }
        let model = app(w)
        model.open(WidgetLink.url(task: 42))
        await eventually { model.chat?.taskToOpen == 42 }
    }

    func testCancellingTheApprovalStopsWaiting() async throws {
        let w = world()
        w.pendingPolls.set(1_000_000)
        let model = app(w)
        model.cloud.signInByApproval()
        await eventually { model.cloud.deviceCode?.userCode == "WXYZ-2345" }
        model.cloud.cancelApproval()
        XCTAssertNil(model.cloud.deviceCode)
        XCTAssertNil(model.cloud.busy)
        let polls = w.cn.requests.filter { $0.target == "/v1/auth/device/poll" }.count
        try await Task.sleep(nanoseconds: 50_000_000)
        XCTAssertLessThanOrEqual(w.cn.requests.filter { $0.target == "/v1/auth/device/poll" }.count, polls + 1, "no more polling")
        XCTAssertNil(model.cloud.error)
        XCTAssertNil(model.cloud.session)
    }
}

/// A value behind a lock, for closures called off the main actor.
final class LockedBox<T>: @unchecked Sendable {
    private let lock = NSLock()
    private var stored: T
    init(_ value: T) { stored = value }
    var value: T { lock.lock(); defer { lock.unlock() }; return stored }
    func set(_ value: T) { lock.lock(); stored = value; lock.unlock() }
    func mutate(_ body: (inout T) -> Void) { lock.lock(); body(&stored); lock.unlock() }
}
