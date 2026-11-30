import XCTest
@testable import Heya

final class PersonalSettingsTests: XCTestCase {
    func testSuccessfulSaveUsesPutResponseWhenGetIsUnavailable() async throws {
        let server = StubServer { request in
            if request.target == "/api/settings/habits" && request.method == "PUT" {
                return .json(#"{"text":"- saved text","base":"saved-base","limit":4000}"#)
            }
            return .error(503, "unavailable")
        }
        let result = try await server.client().savePersonal(habits: true, value: "draft", base: "old-base")
        guard case .habits(let current) = result else { return XCTFail("wrong saved field") }
        XCTAssertEqual(current.text, "- saved text")
        XCTAssertEqual(current.base, "saved-base")
        XCTAssertEqual(result.message, "习惯已保存")
        XCTAssertEqual(server.requests.count, 1)
        let request = try XCTUnwrap(server.requests.first)
        XCTAssertEqual(request.method, "PUT")
        XCTAssertEqual(request.json?["base"] as? String, "old-base")
        XCTAssertTrue(request.signatureValid(publicKey: Fixture.key().publicKeyX963))
        assertNoPrivateKey(in: request)
    }

    func testSignedBaseManagedAndConflict() async throws {
        let server = StubServer { request in
            if request.target == "/api/settings/call-name" {
                return .json(#"{"callName":"朋友","callNameManaged":true}"#)
            }
            if request.target == "/api/settings/habits" {
                if request.json != nil { return .error(409, "habits-changed") }
                return .json(#"{"text":"- new","limit":4000,"base":"hash"}"#)
            }
            return .error(404, "not-found")
        }
        let client = server.client()
        let name = try await client.personalName()
        XCTAssertTrue(name.callNameManaged)
        let habits = try await client.personalHabits()
        XCTAssertEqual(habits.base, "hash")
        do {
            try await client.savePersonal(habits: true, value: "- edited", base: habits.base)
            XCTFail("stale save succeeded")
        } catch let error as APIError {
            XCTAssertEqual(error.status, 409)
            XCTAssertEqual(error.code, "habits-changed")
        }
        let body = try XCTUnwrap(server.requests.last?.json)
        XCTAssertEqual(body["base"] as? String, "hash")
        XCTAssertEqual(body["text"] as? String, "- edited")
        for request in server.requests {
            XCTAssertTrue(request.signatureValid(publicKey: Fixture.key().publicKeyX963))
            assertNoPrivateKey(in: request)
        }
    }

    func testResetContractAndIndependentName() async throws {
        let server = StubServer { request in
            if request.target == "/api/settings/call-name" {
                return .json(#"{"callName":"朋友","callNameManaged":false}"#)
            }
            if request.target == "/api/settings/habits" {
                if request.json?["reset"] as? Bool == true { return .json(#"{"text":"","base":"reset-base","limit":4000}"#) }
                return .error(400, "habits-invalid")
            }
            return .error(404, "not-found")
        }
        let client = server.client()
        do { _ = try await client.personalHabits(); XCTFail("broken habits accepted") }
        catch let error as APIError { XCTAssertEqual(error.code, "habits-invalid") }
        let name = try await client.personalName()
        XCTAssertEqual(name.callName, "朋友")
        try await client.savePersonal(habits: true, value: "", base: "", reset: true)
        let body = try XCTUnwrap(server.requests.last?.json)
        XCTAssertEqual(body["reset"] as? Bool, true)
        XCTAssertEqual(body["text"] as? String, "")
        XCTAssertNil(body["base"])
        for request in server.requests { XCTAssertTrue(request.signatureValid(publicKey: Fixture.key().publicKeyX963)); assertNoPrivateKey(in: request) }
    }
}
