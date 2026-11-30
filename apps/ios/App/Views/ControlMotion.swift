import SwiftUI

enum ControlMotion {
    static let release = Animation.interpolatingSpring(mass: 1, stiffness: 260, damping: 20)
    static let press = Animation.easeOut(duration: 0.1)
}

struct PressFeedback: ViewModifier {
    let isPressed: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        content
            .scaleEffect(isPressed && !reduceMotion ? 0.96 : 1)
            .animation(reduceMotion ? nil : isPressed ? ControlMotion.press : ControlMotion.release, value: isPressed)
            .transaction { if reduceMotion { $0.animation = nil } }
    }
}

/// Kept outside conditional indicators so running → done preserves its history.
/// The first observation is a baseline, including an already completed step.
struct CompletionFeedback<Content: View>: View {
    let done: Bool
    @ViewBuilder let content: (CGFloat, CGFloat, Bool) -> Content
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var previous: Bool?
    @State private var scale: CGFloat = 1
    @State private var stroke: CGFloat = 1
    @State private var drawing = false

    var body: some View {
        content(reduceMotion ? 1 : scale, reduceMotion ? 1 : stroke, drawing && !reduceMotion)
            .task(id: done) {
                let shouldAnimate = previous == false && done && !reduceMotion
                previous = done
                var transaction = Transaction()
                transaction.disablesAnimations = true
                withTransaction(transaction) {
                    scale = shouldAnimate ? 0.8 : 1
                    stroke = shouldAnimate ? 0 : 1
                    drawing = shouldAnimate
                }
                guard shouldAnimate else { return }
                // Let the starting pose render; this task is cancelled on reversal or disappearance.
                do { try await Task.sleep(for: .milliseconds(16)) } catch { return }
                guard !Task.isCancelled else { return }
                withAnimation(reduceMotion ? nil : ControlMotion.release) { scale = 1 }
                withAnimation(reduceMotion ? nil : .linear(duration: 0.3)) { stroke = 1 }
                // Keep the trimmed shape mounted while SwiftUI interpolates to its target.
                // Testing stroke < 1 here would remove it as soon as the target became 1.
                do { try await Task.sleep(for: .milliseconds(300)) } catch { return }
                guard !Task.isCancelled else { return }
                withTransaction(transaction) { drawing = false }
            }
            .onChange(of: reduceMotion) { _, reduced in
                if reduced {
                    var transaction = Transaction()
                    transaction.disablesAnimations = true
                    withTransaction(transaction) { scale = 1; stroke = 1; drawing = false }
                }
            }
            .onDisappear {
                // Navigation may keep this view's state alive while another page is on top.
                // Returning establishes a fresh baseline, even if completion happened offscreen.
                previous = nil
                var transaction = Transaction()
                transaction.disablesAnimations = true
                withTransaction(transaction) { scale = 1; stroke = 1; drawing = false }
            }
    }
}

/// A trimmed check keeps the finished mark's size and color unchanged.
struct CompletionCheck: Shape {
    func path(in rect: CGRect) -> Path {
        var path = Path()
        path.move(to: CGPoint(x: rect.minX + rect.width * 0.12, y: rect.minY + rect.height * 0.52))
        path.addLine(to: CGPoint(x: rect.minX + rect.width * 0.40, y: rect.minY + rect.height * 0.80))
        path.addLine(to: CGPoint(x: rect.minX + rect.width * 0.90, y: rect.minY + rect.height * 0.18))
        return path
    }
}

/// Shares the checkmark's 300 ms drawing progress.
struct PlanCompletionBurst: Shape {
    var progress: CGFloat

    var animatableData: CGFloat {
        get { progress }
        set { progress = newValue }
    }

    func path(in rect: CGRect) -> Path {
        guard progress > 0, progress < 1 else { return Path() }
        let center = CGPoint(x: rect.midX, y: rect.midY)
        var path = Path()
        let travel = 1 - (1 - progress) * (1 - progress)
        let length = 6 * min(progress * 8, 1 - progress)
        let halfWidth = 0.8 * (1 - progress)
        let radius = 7 + 12 * travel
        for ray in 0..<8 {
            let angle = (CGFloat(ray) + 0.5) * .pi / 4
            let dx = cos(angle)
            let dy = sin(angle)
            let start = CGPoint(x: center.x + dx * radius, y: center.y + dy * radius)
            path.move(to: CGPoint(x: start.x - dy * halfWidth, y: start.y + dx * halfWidth))
            path.addLine(to: CGPoint(x: start.x + dx * length, y: start.y + dy * length))
            path.addLine(to: CGPoint(x: start.x + dy * halfWidth, y: start.y - dx * halfWidth))
            path.closeSubpath()
        }

        let star = CGPoint(x: center.x + 10, y: center.y - 10)
        let opening = 5 * min(progress / 0.3, (1 - progress) / 0.7)
        path.move(to: CGPoint(x: star.x, y: star.y - opening))
        for point in 1..<8 {
            let angle = CGFloat(point) * .pi / 4 - .pi / 2
            let distance = point.isMultiple(of: 2) ? opening : opening * 0.3
            path.addLine(to: CGPoint(x: star.x + cos(angle) * distance, y: star.y + sin(angle) * distance))
        }
        path.closeSubpath()
        return path
    }
}
