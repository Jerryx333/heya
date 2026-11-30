import XCTest
@testable import Heya

final class CloudDevicePlatformTests: XCTestCase {
    @MainActor
    func testAndroidApprovalNamesThePlatformInBothLanguages() throws {
        let data = Data(#"{"device":"d_android","kind":"client","platform":"android","name":"Pixel"}"#.utf8)
        let asking = try JSONDecoder().decode(DeviceCodeAsking.self, from: data)
        L.with(.zhHans) { XCTAssertEqual(asking.kindWord, "Android") }
        L.with(.en) { XCTAssertEqual(asking.kindWord, "Android") }
    }

    @MainActor
    func testWindowsApprovalAndRosterLabels() throws {
        let roster = Data(#"{"id":"d","kind":"client","platform":"windows","name":"PC"}"#.utf8)
        let device = try JSONDecoder().decode(CloudDevice.self, from: roster)
        let asking = DeviceCodeAsking(device: "d", kind: "client", platform: "windows", name: "PC")
        for language in [Language.zhHans, .en] {
            L.with(language) {
                XCTAssertEqual(device.kindDescription, "Windows")
                XCTAssertEqual(asking.kindWord, "Windows")
            }
        }
    }

    @MainActor
    func testExistingPlatformsAndHostPrecedenceRemain() {
        L.with(.en) {
            for (platform, word) in [("ios", "iPhone"), ("mac", "Heya on Mac"), ("unknown", "Heya")] {
                XCTAssertEqual(DeviceCodeAsking(device: "d", kind: "client", platform: platform, name: "Device").kindWord, word)
            }
            XCTAssertEqual(DeviceCodeAsking(device: "d", kind: "client", name: "Device").kindWord, "Heya")
            XCTAssertEqual(DeviceCodeAsking(device: "d", kind: "host", platform: "android", name: "Host").kindWord, "Mac background service")
        }
    }
}
