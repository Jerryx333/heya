import XCTest
import UIKit
import SwiftUI
@testable import Heya

final class TaskBackSwipeTests: XCTestCase {
    func testCannotPopWithoutAPreviousController() {
        for count in [-1, 0, 1] {
            XCTAssertFalse(TaskBackSwipePolicy.canBegin(viewControllerCount: count))
        }
    }

    func testCanPopWithAPreviousController() {
        for count in [2, 3, 10] {
            XCTAssertTrue(TaskBackSwipePolicy.canBegin(viewControllerCount: count))
        }
    }
    @MainActor
    func testReplacingDetailsRestoresSystemDelegateAndEnabledState() {
        final class SystemDelegate: NSObject, UIGestureRecognizerDelegate {}
        let system = SystemDelegate()
        let root = UIViewController()
        let first = TaskBackSwipe.Controller()
        let second = TaskBackSwipe.Controller()
        let navigation = UINavigationController(rootViewController: root)
        navigation.loadViewIfNeeded()
        let gesture = navigation.interactivePopGestureRecognizer!
        XCTAssertTrue(gesture is UIScreenEdgePanGestureRecognizer)
        gesture.delegate = system
        gesture.isEnabled = false
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))

        navigation.setViewControllers([root, first], animated: false)
        first.install() // No window yet.
        XCTAssertTrue(gesture.delegate === system)
        window.addSubview(first.view)
        first.install()
        XCTAssertTrue(gesture.delegate === first)
        XCTAssertTrue(gesture.isEnabled)

        navigation.setViewControllers([root, first, second], animated: false)
        window.addSubview(second.view)
        second.install() // New page appears before the previous page restores.
        XCTAssertTrue(gesture.delegate === second)
        first.install() // Covered page cannot steal the delegate back.
        XCTAssertTrue(gesture.delegate === second)
        first.restore()
        XCTAssertTrue(gesture.delegate === second)
        second.restore()
        XCTAssertTrue(gesture.delegate === system)
        XCTAssertFalse(gesture.isEnabled)

        // A later appearance keeps the same system state for this navigation controller.
        second.install()
        second.restore()
        XCTAssertTrue(gesture.delegate === system)
        XCTAssertFalse(gesture.isEnabled)
    }

    @MainActor
    func testHeightChangesDoNotSuspendStayAtEnd() {
        let tracking = TaskTopBarTracking()
        var height: CGFloat = 44
        let binding = Binding<CGFloat>(get: { height }, set: { height = $0 })
        tracking.updateHeight(44, current: binding, reduceMotion: false)
        tracking.updateHeight(88, current: binding, reduceMotion: false)
        XCTAssertEqual(height, 88)
        XCTAssertFalse(tracking.isAnimating)
        tracking.updateHeight(60, current: binding, reduceMotion: true)
        XCTAssertEqual(height, 60)
        XCTAssertFalse(tracking.isAnimating)
        tracking.beginAnimation()
        XCTAssertTrue(tracking.isAnimating, "Visibility transitions still suspend bottom anchoring")
    }
}
