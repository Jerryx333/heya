import XCTest
@testable import Heya

final class KeychainTests: XCTestCase {
    func testKeychainRoundTripOnThisDevice() throws {
        // The real keychain, under a service name of its own so nothing of the app is touched.
        let store = KeychainStore(service: "heya.app.tests." + UUID().uuidString)
        defer { try? store.delete("probe") }
        do {
            _ = try store.read("probe")
        } catch let error as KeychainError where error.status == errSecMissingEntitlement {
            // Built with CODE_SIGNING_ALLOWED=NO: an unsigned simulator app gets no keychain at all. The project's
            // default simulator signing (ad hoc, no team) has one.
            throw XCTSkip("keychain unavailable in an unsigned build (errSecMissingEntitlement)")
        }
        XCTAssertNil(try store.read("probe"))
        try store.write(Data("one".utf8), account: "probe")
        try store.write(Data("two".utf8), account: "probe")
        XCTAssertEqual(try store.read("probe"), Data("two".utf8))
        try store.delete("probe")
        XCTAssertNil(try store.read("probe"))
        try store.delete("probe")
    }
}
