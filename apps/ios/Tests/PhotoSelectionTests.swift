import XCTest
@testable import Heya

/// Heya's own photo picker keeps what is ticked in the order ticked, never past the limit.
final class PhotoSelectionTests: XCTestCase {
    func testNumbersFollowTheOrderTicked() {
        var selection = PhotoSelection(limit: 9)
        XCTAssertEqual(selection.toggle("c"), .added)
        XCTAssertEqual(selection.toggle("a"), .added)
        XCTAssertEqual(selection.ids, ["c", "a"])
        XCTAssertEqual(selection.number(of: "c"), 1)
        XCTAssertEqual(selection.number(of: "a"), 2)
        XCTAssertNil(selection.number(of: "b"))
    }

    func testUntickingRenumbersTheRest() {
        var selection = PhotoSelection(limit: 9)
        ["a", "b", "c"].forEach { selection.toggle($0) }
        XCTAssertEqual(selection.toggle("a"), .removed)
        XCTAssertEqual(selection.ids, ["b", "c"])
        XCTAssertEqual(selection.number(of: "c"), 2)
    }

    func testFullRefusesMoreButStillUnticks() {
        var selection = PhotoSelection(limit: 2)
        selection.toggle("a")
        selection.toggle("b")
        XCTAssertTrue(selection.isFull)
        XCTAssertEqual(selection.toggle("c"), .full)
        XCTAssertEqual(selection.ids, ["a", "b"])
        XCTAssertEqual(selection.toggle("b"), .removed)
        XCTAssertEqual(selection.toggle("c"), .added)
        XCTAssertEqual(selection.ids, ["a", "c"])
    }

    func testNegativeLimitTakesNothing() {
        var selection = PhotoSelection(limit: -3)
        XCTAssertEqual(selection.toggle("a"), .full)
        XCTAssertTrue(selection.ids.isEmpty)
    }
}

/// A picture removed while still being read stops its read: an iCloud original stops downloading.
@MainActor
final class DraftLoadCancelTests: XCTestCase {
    func testRemovingADraftCancelsItsRead() async throws {
        let draft = ImageDraft()
        let started = expectation(description: "read started")
        let stopped = expectation(description: "read cancelled")
        draft.add {
            started.fulfill()
            do { try await Task.sleep(nanoseconds: 30_000_000_000) } catch { stopped.fulfill(); throw error }
            return Data()
        }
        await fulfillment(of: [started], timeout: 5)
        draft.remove(try XCTUnwrap(draft.images.first).id)
        await fulfillment(of: [stopped], timeout: 5)
        XCTAssertTrue(draft.images.isEmpty)
    }

    func testClearCancelsEveryRead() async {
        let draft = ImageDraft()
        let stopped = expectation(description: "both cancelled")
        stopped.expectedFulfillmentCount = 2
        for _ in 0..<2 {
            draft.add {
                do { try await Task.sleep(nanoseconds: 30_000_000_000) } catch { stopped.fulfill(); throw error }
                return Data()
            }
        }
        await Task.yield()
        draft.clear()
        await fulfillment(of: [stopped], timeout: 5)
    }
}
