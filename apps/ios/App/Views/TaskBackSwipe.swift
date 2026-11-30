import SwiftUI
import UIKit
import ObjectiveC

/// Restores UIKit's edge-only pop while this detail hides the navigation bar.
struct TaskBackSwipe: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> Controller { Controller() }
    func updateUIViewController(_ controller: Controller, context: Context) {}
    static func dismantleUIViewController(_ controller: Controller, coordinator: ()) { controller.restore() }

    final class Controller: UIViewController, UIGestureRecognizerDelegate {
        private weak var popGesture: UIGestureRecognizer?
        private var original: OriginalState?
        private static var originalStateKey: UInt8 = 0

        // Retained once per navigation controller, independently of detail controller lifetimes.
        private final class OriginalState {
            let delegate: UIGestureRecognizerDelegate
            let enabled: Bool
            init(delegate: UIGestureRecognizerDelegate, enabled: Bool) {
                self.delegate = delegate
                self.enabled = enabled
            }
        }

        override func loadView() {
            view = UIView()
            view.isUserInteractionEnabled = false
        }

        override func didMove(toParent parent: UIViewController?) {
            super.didMove(toParent: parent)
            if parent == nil { restore() }
        }

        override func viewDidAppear(_ animated: Bool) {
            super.viewDidAppear(animated)
            install()
        }

        override func viewWillDisappear(_ animated: Bool) {
            super.viewWillDisappear(animated)
            restore()
        }

        func install() {
            guard let navigation = navigationController, view.window != nil else { return }
            var page: UIViewController = self
            while let parent = page.parent, parent !== navigation { page = parent }
            guard navigation.topViewController === page,
                  let gesture = navigation.interactivePopGestureRecognizer,
                  // Never replace this with a full-screen pan: the conversation and board page horizontally.
                  gesture is UIScreenEdgePanGestureRecognizer else { return }
            if popGesture !== gesture { restore() }
            let saved = objc_getAssociatedObject(navigation, &Self.originalStateKey) as? OriginalState
            if let saved {
                original = saved
            } else {
                // A replacing detail must inherit the system state, never save the other detail as original.
                let inherited = (gesture.delegate as? Controller)?.original
                guard let state = inherited ?? gesture.delegate.map({ OriginalState(delegate: $0, enabled: gesture.isEnabled) }) else {
                    return // No system delegate to restore: do not take ownership.
                }
                original = state
                objc_setAssociatedObject(navigation, &Self.originalStateKey, state, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
            }
            popGesture = gesture
            gesture.delegate = self
            gesture.isEnabled = true
        }

        func restore() {
            if let gesture = popGesture, gesture.delegate === self, let original {
                gesture.delegate = original.delegate
                gesture.isEnabled = original.enabled
            }
            popGesture = nil
            original = nil
        }

        func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
            navigationController?.transitionCoordinator == nil &&
            TaskBackSwipePolicy.canBegin(viewControllerCount: navigationController?.viewControllers.count ?? 0)
        }

        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                               shouldBeRequiredToFailBy otherGestureRecognizer: UIGestureRecognizer) -> Bool {
            // Only the system edge gesture wins; drags starting inside the page keep normal paging/scrolling.
            gestureRecognizer === popGesture && otherGestureRecognizer is UIPanGestureRecognizer
        }
    }
}
