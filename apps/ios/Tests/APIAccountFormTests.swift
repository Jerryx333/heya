import XCTest
@testable import Heya

@MainActor
final class APIAccountFormTests: XCTestCase {
    func testAPIAdditionSendsSignedAllowlistedBodyAndClearsKey() async throws {
        for agent in ["claude", "codex"] {
            let server = StubServer { _ in .json(#"{"name":"api","message":"已添加"}"#) }
            let form = APIAccountForm(), secret = "test-only-api-form-secret"
            form.agent = agent
            form.baseUrl = " https://example.test/v1 "
            form.key = secret
            form.smallModel = " test-small "
            form.label = " 检查用 "
            let saved = await form.submit(client: server.client())
            XCTAssertTrue(saved)
            XCTAssertEqual(form.key, "")
            XCTAssertFalse(form.sending)
            XCTAssertNil(form.message)
            let request = try XCTUnwrap(server.requests.first)
            XCTAssertEqual(request.target, "/api/accounts")
            XCTAssertEqual(request.method, "POST")
            XCTAssertEqual(request.json as? [String: String], ["kind": "api", "agent": agent, "baseUrl": "https://example.test/v1",
                                                              "smallModel": "test-small", "label": "检查用", "key": secret])
            XCTAssertTrue(request.signatureValid(publicKey: Fixture.key().publicKeyX963))
            XCTAssertFalse((form.message ?? "").contains(secret))
            XCTAssertEqual(server.requests.count, 1)
        }
    }

    func testOptionalLabelOmittedAndFailedSubmissionClearsSecretWithoutEchoingError() async throws {
        let secret = "test-only-server-echo-secret"
        let server = StubServer { _ in .json("{\"error\":\"invalid\",\"message\":\"" + secret + "\"}", status: 400) }
        let form = APIAccountForm()
        form.baseUrl = "https://example.test"
        form.key = secret
        form.smallModel = "gpt-test"
        let saved = await form.submit(client: server.client())
        XCTAssertFalse(saved)
        XCTAssertEqual(form.key, "")
        XCTAssertEqual(form.baseUrl, "https://example.test")
        XCTAssertFalse(form.ready)
        XCTAssertFalse(form.sending)
        XCTAssertNotNil(form.message)
        XCTAssertFalse((form.message ?? "").contains(secret))
        let body = try XCTUnwrap(server.requests.first?.json)
        XCTAssertEqual(Set(body.keys), ["kind", "agent", "baseUrl", "smallModel", "key"])
    }

    func testKeyClearsWhileRequestIsInFlightAndCannotSubmitTwice() async throws {
        let secret = "test-only-in-flight-key"
        let sent = expectation(description: "API request sent")
        let server = StubServer { _ in
            sent.fulfill()
            return .json("{}").delayed(0.5)
        }
        let form = APIAccountForm()
        form.baseUrl = "https://example.test"
        form.key = secret
        form.smallModel = "gpt-test"
        let submission = Task { await form.submit(client: server.client()) }
        await fulfillment(of: [sent], timeout: 2)
        XCTAssertTrue(form.sending)
        XCTAssertEqual(form.key, "")
        XCTAssertFalse(form.ready)
        let duplicate = await form.submit(client: server.client())
        XCTAssertFalse(duplicate)
        let saved = await submission.value
        XCTAssertTrue(saved)
        XCTAssertEqual(server.requests.count, 1)
        XCTAssertFalse((form.message ?? "").contains(secret))
    }

    func testIncompleteFormDoesNotSendAnything() async {
        let server = StubServer { _ in .json("{}") }
        let form = APIAccountForm()
        form.baseUrl = "https://example.test"
        form.key = "test-only-incomplete-key"
        form.smallModel = "  "
        XCTAssertFalse(form.ready)
        let saved = await form.submit(client: server.client())
        XCTAssertFalse(saved)
        XCTAssertTrue(server.requests.isEmpty)
    }
}
