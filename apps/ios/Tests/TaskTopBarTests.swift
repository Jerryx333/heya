import XCTest
import SwiftUI
@testable import Heya

final class TaskTopBarTests: XCTestCase {
    func testFirstMeasuredHeightCorrectsFallbackWithoutAnimation() {
        let tracking = TaskTopBarTracking()
        var height: CGFloat = 44
        let binding = Binding(get: { height }, set: { height = $0 })
        tracking.updateHeight(0, current: binding, reduceMotion: false)
        tracking.updateHeight(.infinity, current: binding, reduceMotion: false)
        XCTAssertEqual(height, 44)
        tracking.updateHeight(72, current: binding, reduceMotion: false)
        XCTAssertEqual(height, 72)
        XCTAssertFalse(tracking.isAnimating)
        tracking.updateHeight(90, current: binding, reduceMotion: false)
        XCTAssertEqual(height, 90)
        XCTAssertFalse(tracking.isAnimating, "顶栏变高不能暂停 StayAtEnd 跟到底")
        tracking.updateHeight(60, current: binding, reduceMotion: false)
        XCTAssertFalse(tracking.isAnimating, "顶栏变矮也不能暂停 StayAtEnd 跟到底")
    }

    func testMeasurementMatchingFallbackStillCompletesFirstMeasurement() {
        let tracking = TaskTopBarTracking()
        var height: CGFloat = 44
        let binding = Binding(get: { height }, set: { height = $0 })
        tracking.updateHeight(44, current: binding, reduceMotion: false)
        XCTAssertFalse(tracking.isAnimating)
        tracking.updateHeight(72, current: binding, reduceMotion: false)
        XCTAssertEqual(height, 72)
        XCTAssertFalse(tracking.isAnimating, "顶栏变高不能暂停 StayAtEnd 跟到底")
    }

    private func replay(_ offsets: [Double], bar: Double = 44, content: Double = 1600,
                        visible: Double = 600) -> [Bool] {
        var state = TaskTopBar()
        return offsets.map {
            state = state.next(offset: $0, barHeight: bar, contentHeight: content, visibleHeight: visible)
            return state.hidden
        }
    }

    func testNearTopAlwaysVisible() {
        XCTAssertEqual(replay([0, 20, 50, 87]), [false, false, false, false])
        XCTAssertEqual(replay([200, 220, 80, -20, 0]), [false, true, false, false, false])
        XCTAssertEqual(replay([0, 100, 119], bar: 60), [false, false, false])
    }

    func testLeavingNearTopStartsFreshDistance() {
        XCTAssertEqual(replay([80, 85, 90, 96, 97]), [false, false, false, false, true])
        XCTAssertEqual(replay([80, 100, 106, 107]), [false, false, false, true])
    }

    func testNearBottomDoesNotHideAndRebasesAfterLeaving() {
        XCTAssertEqual(replay([950, 957, 980, 1000]), [false, false, false, false])
        XCTAssertEqual(replay([940, 947, 953]), [false, true, true])
        XCTAssertEqual(replay([970, 950, 957, 964]), [false, false, false, false])
    }

    func testSixPointJitterDoesNotSwitch() {
        XCTAssertEqual(replay([200, 203, 206, 202, 205, 200, 206]), Array(repeating: false, count: 7))
        XCTAssertEqual(replay([200, 210, 207, 204, 208, 205]), [false, true, true, true, true, true])
    }

    func testDownHidesAndUpReturns() {
        XCTAssertEqual(replay([200, 203, 207, 215, 212, 208]), [false, false, true, true, true, false])
    }

    // The bridge keeps scrolling true after finger-up while UIScrollView is decelerating.
    func testInertialScrollHidesAndReturns() {
        var state = TaskTopBar()
        for offset in [200.0, 203.0] {
            state = state.next(offset: offset, barHeight: 44, contentHeight: 1600, visibleHeight: 600)
        }
        XCTAssertFalse(state.hidden)
        state = state.next(offset: 211, barHeight: 44, contentHeight: 1600, visibleHeight: 600, scrolling: true)
        XCTAssertTrue(state.hidden)
        state = state.next(offset: 203, barHeight: 44, contentHeight: 1600, visibleHeight: 600, scrolling: true)
        XCTAssertFalse(state.hidden)
    }

    func testBottomBounceDoesNotReveal() {
        XCTAssertEqual(replay([900, 910, 1000, 1020, 1010, 1000, 1000]),
                       [false, true, true, true, true, true, true])
        XCTAssertEqual(replay([900, 910, 1020, 1000, 992]), [false, true, true, true, false])
    }

    func testShortContentAndInitialBottomStayVisible() {
        XCTAssertEqual(replay([0, 10, 0, -10], content: 400), [false, false, false, false])
        XCTAssertEqual(replay([1000]), [false])
    }

    func testProgrammaticScrollKeyboardAndLayoutRebase() {
        var state = TaskTopBar()
        func step(_ y: Double, visible: Double = 600, scrolling: Bool = true, forced: Bool = false) {
            state = state.next(offset: y, barHeight: 44, contentHeight: 1600,
                               visibleHeight: visible, scrolling: scrolling, forcedVisible: forced)
        }
        step(200)
        step(500, scrolling: false)
        XCTAssertFalse(state.hidden)
        step(510)
        XCTAssertTrue(state.hidden)
        step(466, visible: 644)
        XCTAssertTrue(state.hidden, "Layout change is not upward reading")
        step(466, visible: 644, forced: true)
        XCTAssertFalse(state.hidden)
        step(700, visible: 644, forced: true)
        XCTAssertFalse(state.hidden)
    }
}
