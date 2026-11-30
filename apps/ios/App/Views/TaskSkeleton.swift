import SwiftUI

/// Grey stand-ins shaped like the task page's rows while heya is read:
/// the whole page for a task this phone never kept, one report at the end while a kept record is brought up to date.
/// A slow sheen runs across them; with Reduce Motion on they stay still. Read out as「正在更新…」.
struct TaskSkeleton: View {
    enum Shape { case page, tail }
    let shape: Shape

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            if shape == .page {
                report(lines: [1, 0.94, 0.72])
                owner(width: 0.55)
                report(lines: [1, 0.9, 0.96, 0.5])
            } else {
                report(lines: [1, 0.62])
            }
        }
        .modifier(Sheen())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(L.task.updating)
    }

    /// heya's side: the label line, then the text.
    private func report(lines: [CGFloat]) -> some View {
        VStack(alignment: .leading, spacing: 9) {
            bar(width: 0.32, height: 10)
            ForEach(lines.indices, id: \.self) { bar(width: lines[$0], height: 12) }
        }
    }

    /// The owner's bubble on the right.
    private func owner(width: CGFloat) -> some View {
        GeometryReader { geo in
            RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous).fill(Palette.card2)
                .frame(width: geo.size.width * width).frame(maxWidth: .infinity, alignment: .trailing)
        }
        .frame(height: 40)
    }

    private func bar(width: CGFloat, height: CGFloat) -> some View {
        GeometryReader { geo in
            RoundedRectangle(cornerRadius: height / 2, style: .continuous).fill(Palette.card2)
                .frame(width: geo.size.width * width)
        }
        .frame(height: height)
    }
}

/// A soft light band crossing the stand-ins every 1.4 s; none under Reduce Motion.
private struct Sheen: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var phase: CGFloat = -1

    func body(content: Content) -> some View {
        if reduceMotion {
            content
        } else {
            content
                .overlay {
                    GeometryReader { geo in
                        LinearGradient(colors: [.clear, Palette.ground.opacity(0.55), .clear], startPoint: .leading, endPoint: .trailing)
                            .frame(width: geo.size.width * 0.6)
                            .offset(x: phase * geo.size.width * 1.3)
                    }
                    .mask(content)
                    .allowsHitTesting(false)
                }
                .onAppear {
                    withAnimation(.linear(duration: 1.4).repeatForever(autoreverses: false)) { phase = 1 }
                }
        }
    }
}
