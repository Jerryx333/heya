import XCTest
@testable import Heya

final class APIClientTests: XCTestCase {

    func testEveryOtherRequestCarriesTheDeviceAndVerifies() async throws {
        let server = StubServer { request in
            switch request.target {
            case "/api/me": return .json(#"{"deviceId":"dev-1","name":"iPhone","fingerprint":"F","status":"active"}"#)
            case "/api/history?before=120&limit=50": return .json(historyJSON([eventJSON(119)], oldest: 1, watermark: 300))
            case "/api/messages": return .json(#"{"requestId":"app:c1"}"#)
            default: return .error(404, "not-found")
            }
        }
        let client = server.client()
        _ = try await client.me()
        let page = try await client.history(before: 120, limit: 50)
        XCTAssertEqual(page.events.map(\.id), [119])
        let sent = try await client.sendMessage(clientId: "c1", text: "你好 / \"quoted\"")
        XCTAssertEqual(sent.requestId, "app:c1")

        XCTAssertEqual(server.requests.map(\.target), ["/api/me", "/api/history?before=120&limit=50", "/api/messages"])
        for request in server.requests {
            XCTAssertEqual(request.header("X-Heya-Device"), "dev-1")
            XCTAssertTrue(request.signatureValid(publicKey: Fixture.key().publicKeyX963), request.target)
            assertNoPrivateKey(in: request)
        }
        let body = try XCTUnwrap(server.requests.last?.json)
        XCTAssertEqual(body["clientId"] as? String, "c1")
        XCTAssertEqual(body["text"] as? String, "你好 / \"quoted\"")
    }

    func testSearchAndATaskFromAnEntry() async throws {
        let server = StubServer { request in
            switch request.target {
            case "/api/search?q=bark%20%E5%85%B3%26x": return .json(#"{"hits":[{"kind":"task","task":3,"title":"t","at":5,"who":"report","text":"x"}],"total":1}"#)
            case "/api/tasks/3?from=5": return .json(#"{"task":{"id":3,"title":"t","status":"idle"},"timeline":[]}"#)
            default: return .error(404, "not-found")
            }
        }
        let client = server.client()
        let result = try await client.search("bark 关&x")
        XCTAssertEqual(result.hits.first?.task, 3)
        _ = try await client.task(id: 3, from: 5)
        XCTAssertEqual(server.requests.map(\.target), ["/api/search?q=bark%20%E5%85%B3%26x", "/api/tasks/3?from=5"])
    }

    func testHistoryQueryVariants() {
        XCTAssertEqual(APIClient.historyPath(before: nil, limit: nil), "/api/history")
        XCTAssertEqual(APIClient.historyPath(before: nil, limit: 50), "/api/history?limit=50")
        XCTAssertEqual(APIClient.historyPath(before: 120, limit: 50), "/api/history?before=120&limit=50")
    }

    func testSignedPathMatchesTheRequestLine() throws {
        let server = StubServer()
        let request = try server.client().makeRequest(method: "GET", path: "/api/history?before=7&limit=3", body: nil)
        XCTAssertEqual(request.url?.absoluteString, server.baseURL.absoluteString + "/api/history?before=7&limit=3")
        XCTAssertThrowsError(try server.client().makeRequest(method: "GET", path: "/api/a b", body: nil),
                             "a path that would be re-encoded on the wire cannot be signed as is")
    }

    func testErrorsMapToContractCodes() async throws {
        let server = StubServer()
        let client = server.client()
        server.setHandler { _ in .error(503, "busy", headers: ["Retry-After": "5"]) }
        await assertThrows(APIError.http(status: 503, code: "busy", retryAfter: 5)) { _ = try await client.sendMessage(clientId: "c", text: "t") }

        server.setHandler { _ in .error(403, "revoked") }
        do {
            _ = try await client.me()
            XCTFail("expected an error")
        } catch let error as APIError {
            XCTAssertTrue(error.isRevoked)
            XCTAssertFalse(error.isTransient)
        }

        server.setHandler { _ in .offline() }
        await assertThrows(APIError.transport(.notConnectedToInternet)) { _ = try await client.me() }

        server.setHandler { _ in .json("not json") }
        await assertThrows(APIError.badResponse) { _ = try await client.me() }
    }

    func testEventStreamRequest() async throws {
        let server = StubServer { _ in .sse(["event: hello\ndata: {\"watermark\":0,\"oldest\":0,\"serverTime\":1}\n\n"]) }
        let client = server.client()
        let bytes = try await client.openEvents(lastEventId: 41)
        var text = ""
        for try await byte in bytes { text.append(Character(UnicodeScalar(byte))) }
        XCTAssertTrue(text.hasPrefix("event: hello"))

        let request = try XCTUnwrap(server.requests.first)
        XCTAssertEqual(request.target, "/api/events")
        XCTAssertEqual(request.header("Last-Event-ID"), "41")
        XCTAssertEqual(request.header("Accept"), "text/event-stream")
        XCTAssertTrue(request.signatureValid(publicKey: Fixture.key().publicKeyX963), "the SSE GET is signed too")

        _ = try await client.openEvents(lastEventId: nil)
        XCTAssertNil(server.requests.last?.header("Last-Event-ID"), "a first connection starts from now")

        server.setHandler { _ in .error(403, "revoked") }
        await assertThrows(APIError.http(status: 403, code: "revoked", retryAfter: nil)) { _ = try await client.openEvents(lastEventId: nil) }
    }

    private func assertThrows(_ expected: APIError, file: StaticString = #filePath, line: UInt = #line,
                              _ body: () async throws -> Void) async {
        do {
            try await body()
            XCTFail("expected \(expected)", file: file, line: line)
        } catch {
            XCTAssertEqual(error as? APIError, expected, file: file, line: line)
        }
    }
}
