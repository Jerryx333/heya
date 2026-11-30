import SwiftUI
import UIKit

/// Place inside a scroll view's content. Observe the actual enclosing scroll view, including iOS 17.
/// Dragging and deceleration count; initial bottom anchoring and scrollTo never hide the bar.
struct TaskTopBarScroll: UIViewRepresentable {
    var sample: (Double, Double, Double, Bool) -> Void

    func makeUIView(context: Context) -> Probe { Probe(sample: sample) }
    func updateUIView(_ view: Probe, context: Context) { view.sample = sample }
    static func dismantleUIView(_ view: Probe, coordinator: ()) { view.observation = nil }

    final class Probe: UIView {
        var sample: (Double, Double, Double, Bool) -> Void
        var observation: NSKeyValueObservation?
        weak var scroll: UIScrollView?
        init(sample: @escaping (Double, Double, Double, Bool) -> Void) {
            self.sample = sample
            super.init(frame: .zero)
            isUserInteractionEnabled = false
        }
        required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
        override func didMoveToWindow() {
            super.didMoveToWindow()
            // SwiftUI may attach the representable before its enclosing scroll view is in the tree.
            DispatchQueue.main.async { [weak self] in self?.attach() }
        }
        private func attach() {
            var parent = superview
            while let view = parent, !(view is UIScrollView) { parent = view.superview }
            guard let found = parent as? UIScrollView, found !== scroll else { return }
            scroll = found
            observation = found.observe(\.contentOffset, options: [.initial, .new]) { [weak self] scroll, _ in
                // Defer SwiftUI state writes out of UIKit's layout pass.
                let top = scroll.adjustedContentInset.top
                let bottom = scroll.adjustedContentInset.bottom
                let values = (Double(scroll.contentOffset.y + top), Double(scroll.contentSize.height),
                              Double(scroll.bounds.height - top - bottom), scroll.isDragging || scroll.isDecelerating)
                DispatchQueue.main.async { [weak self] in
                    self?.sample(values.0, values.1, values.2, values.3)
                }
            }
        }
    }
}

/// Offset bookkeeping does not invalidate the whole task page on every scroll frame.
final class TaskTopBarTracking {
    var state = TaskTopBar()
    private var hasMeasuredHeight = false
    private var animationEnds: TimeInterval = 0
    var isAnimating: Bool { Date.timeIntervalSinceReferenceDate < animationEnds }
    func beginAnimation() { animationEnds = Date.timeIntervalSinceReferenceDate + 0.35 }

    func updateHeight(_ height: CGFloat, current: Binding<CGFloat>, reduceMotion: Bool) {
        guard height.isFinite, height > 0 else { return }
        let firstMeasurement = !hasMeasuredHeight
        hasMeasuredHeight = true
        guard height != current.wrappedValue else { return }
        if firstMeasurement {
            var transaction = Transaction()
            transaction.disablesAnimations = true
            withTransaction(transaction) { current.wrappedValue = height }
        } else {
            withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.3)) { current.wrappedValue = height }
        }
    }
}
