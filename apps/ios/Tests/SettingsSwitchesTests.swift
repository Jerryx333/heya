import XCTest
@testable import Heya

final class SettingsSwitchesTests: XCTestCase {
    func testSignedReadAndSingleFieldWrites() async throws {
        let server = StubServer { request in
            guard request.target == "/api/settings/switches" else { return .error(404, "not-found") }
            if request.json?["autopilotDefault"] as? Bool == true {
                return .json(#"{"handsoff":true,"privacyMask":false,"autopilotDefault":true,"shadow":true,"machine":"Test Mac"}"#)
            }
            return .json(#"{"handsoff":true,"privacyMask":false,"shadow":true,"machine":"Test Mac"}"#)
        }
        let client = server.client()
        let value = try await client.settingsSwitches()
        XCTAssertEqual(value.machine, "Test Mac")
        XCTAssertTrue(value.shadow)
        XCTAssertFalse(value.autopilotDefault)
        _ = try await client.saveSettingsSwitch(.handsoff, on: false)
        _ = try await client.saveSettingsSwitch(.privacyMask, on: true)
        let updated = try await client.saveSettingsSwitch(.autopilotDefault, on: true)
        XCTAssertTrue(updated.autopilotDefault)
        XCTAssertEqual(server.requests.map(\.method), ["GET", "POST", "POST", "POST"])
        XCTAssertEqual(server.requests[3].json?["autopilotDefault"] as? Bool, true)
        XCTAssertEqual(server.requests[3].json?.count, 1)
        XCTAssertEqual(server.requests[1].json?["handsoff"] as? Bool, false)
        XCTAssertEqual(server.requests[2].json?["privacyMask"] as? Bool, true)
        XCTAssertEqual(server.requests[1].json?.count, 1)
        XCTAssertEqual(server.requests[2].json?.count, 1)
        for request in server.requests {
            XCTAssertTrue(request.signatureValid(publicKey: Fixture.key().publicKeyX963))
            assertNoPrivateKey(in: request)
        }
    }
    func testDeniedWriteIsNotSuccess() async throws {
        let server = StubServer { _ in .error(403, "revoked") }
        do {
            _ = try await server.client().saveSettingsSwitch(.handsoff, on: true)
            XCTFail("revoked device accepted")
        } catch let error as APIError { XCTAssertEqual(error.status, 403) }
    }
}
