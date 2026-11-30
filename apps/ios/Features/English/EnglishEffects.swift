import SwiftUI

/// A burst of sparks where a screen was typed right (example.invalid's ParticleBurst), fewer than example.invalid's (老板标注 11
/// 「彩纸少一点，别盖住键盘和工具栏」): drawn only over the words, in the theme's colours, gone in a second.
struct EnglishSparks: View {
    /// Goes up for each burst; `big` for a whole sentence done.
    let trigger: Int
    let big: Bool
    @State private var bursts: [Burst] = []

    struct Burst: Identifiable {
        let id: Int
        let start: Date
        let pieces: [Piece]
    }

    struct Piece {
        let angle: Double
        let speed: Double
        let size: Double
        let tone: Int
        let spin: Double
    }

    var body: some View {
        TimelineView(.animation(paused: bursts.isEmpty)) { timeline in
            Canvas { context, size in
                let now = timeline.date
                let origin = CGPoint(x: size.width / 2, y: size.height * 0.42)
                for burst in bursts {
                    let t = now.timeIntervalSince(burst.start)
                    guard t < 1.1 else { continue }
                    let fade = max(0, 1 - t / 1.1)
                    for piece in burst.pieces {
                        let distance = piece.speed * (1 - exp(-3.2 * t)) * 110
                        let x = origin.x + cos(piece.angle) * distance
                        let y = origin.y + sin(piece.angle) * distance + 70 * t * t
                        var shape = context
                        shape.opacity = fade
                        shape.translateBy(x: x, y: y)
                        shape.rotate(by: .radians(piece.spin * t * 6))
                        let rect = CGRect(x: -piece.size / 2, y: -piece.size / 4, width: piece.size, height: piece.size / 2)
                        shape.fill(Path(roundedRect: rect, cornerRadius: 1.5), with: .color(Self.tones[piece.tone]))
                    }
                }
            }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
        .onChange(of: trigger) { _, n in
            let count = big ? 22 : 10
            let pieces = (0..<count).map { _ in
                Piece(angle: .random(in: -Double.pi...0) + .random(in: -0.3...0.3), speed: .random(in: 0.55...1.15),
                      size: .random(in: 6...10), tone: .random(in: 0..<Self.tones.count), spin: .random(in: -1...1))
            }
            let now = Date()
            bursts = bursts.filter { now.timeIntervalSince($0.start) < 1.1 } + [Burst(id: n, start: now, pieces: pieces)]
            Task {
                try? await Task.sleep(for: .milliseconds(1200))
                bursts.removeAll { Date().timeIntervalSince($0.start) >= 1.1 }
            }
        }
    }

    static let tones = [Palette.online, Palette.accent, Palette.amber]
}

/// A light shake on a wrong word (example.invalid's shake-x, smaller): a few points left and right over a third of a second.
struct EnglishShake: GeometryEffect {
    var amount: CGFloat = 5
    var animatableData: CGFloat

    init(_ shakes: Int, amount: CGFloat = 5) {
        animatableData = CGFloat(shakes)
        self.amount = amount
    }

    func effectValue(size: CGSize) -> ProjectionTransform {
        let fraction = animatableData - animatableData.rounded(.down)
        let x = amount * sin(fraction * .pi * 6) * (1 - fraction)
        return ProjectionTransform(CGAffineTransform(translationX: x, y: 0))
    }
}

/// The streak in the top bar beside the gear (老板标注 3「连击固定在顶栏齿轮旁边」): × N in the level's colour, the
/// level's name small under it; a bump each time it goes up, none with Reduce Motion. No glow (apps/ios rule).
struct EnglishComboBadge: View {
    let count: Int
    var still = false

    var body: some View {
        let level = EnglishCombo.level(count)
        let color = Self.color(level.tone)
        VStack(alignment: .trailing, spacing: 0) {
            Text(verbatim: "×\(count)").font(.geist(17, .semibold)).monospacedDigit().foregroundStyle(color)
                .contentTransition(.numericText(value: Double(count)))
            Text(verbatim: ET.t.comboLevel(count)).font(.geist(10, .semibold)).tracking(0.4).foregroundStyle(color.opacity(0.85))
        }
        .keyframeAnimator(initialValue: 1.0, trigger: count) { view, scale in view.scaleEffect(scale) } keyframes: { _ in
            KeyframeTrack { SpringKeyframe(still ? 1 : 1.22, duration: 0.12); SpringKeyframe(1.0, duration: 0.25) }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(ET.t.comboAccessibility(count, ET.t.comboLevel(count)))
    }

    static func color(_ tone: EnglishCombo.Tone) -> Color {
        switch tone {
        case .online: return Palette.online
        case .accent: return Palette.accent
        case .amber: return Palette.amber
        }
    }
}

/// Text wrapped into lines of about the same length, as CSS `text-wrap: balance` (老板标注 4「整句中文……均衡换行」):
/// the narrowest width that still needs no more lines than the full width does.
struct BalancedWidth: Layout {
    var centered = false

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        guard let view = subviews.first else { return .zero }
        let width = proposal.width ?? view.sizeThatFits(.unspecified).width
        let full = view.sizeThatFits(ProposedViewSize(width: width, height: nil))
        return CGSize(width: width, height: full.height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        guard let view = subviews.first else { return }
        let width = Self.balanced(view, width: bounds.width)
        let x = centered ? bounds.minX + (bounds.width - width) / 2 : bounds.minX
        view.place(at: CGPoint(x: x, y: bounds.minY), proposal: ProposedViewSize(width: width, height: bounds.height))
    }

    static func balanced(_ view: LayoutSubview, width: CGFloat) -> CGFloat {
        let height = view.sizeThatFits(ProposedViewSize(width: width, height: nil)).height
        var low = width * 0.5, high = width
        for _ in 0..<10 {
            let mid = (low + high) / 2
            if view.sizeThatFits(ProposedViewSize(width: mid, height: nil)).height > height + 0.5 { low = mid } else { high = mid }
        }
        return high
    }
}
