import SwiftUI

/// Under the last message: the current round in muted text, with a stop button while it runs.
struct ProgressFooter: View {
    let chat: ChatModel

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private static let epoch = Date(timeIntervalSince1970: 0)

    var body: some View {
        // Nothing at all when there is nothing to say: an empty, ticking TimelineView as the lazy stack's last
        // row kept SwiftUI laying out in a loop (iOS 26), and the app stopped responding.
        if let display = chat.progressDisplay(at: Date()) {
            CompletionFeedback(done: display.indicator == .done) { scale, stroke, drawing in
                if chat.progress?.phase.isRunning == true {
                    // Ticks every second while a round runs (its elapsed time), on a fixed schedule.
                    TimelineView(.periodic(from: Self.epoch, by: 1)) { context in
                        content(chat.progressDisplay(at: context.date) ?? display, scale: scale, stroke: stroke, drawing: drawing)
                    }
                } else {
                    content(display, scale: scale, stroke: stroke, drawing: drawing)
                }
            }
        }
    }

    private func content(_ display: ProgressDisplay, scale: CGFloat, stroke: CGFloat, drawing: Bool) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .center, spacing: 8) {
                HStack(alignment: .center, spacing: 8) {
                    indicator(display.indicator, scale: scale, stroke: stroke, drawing: drawing)
                    ForEach(display.tags, id: \.self) { Tag(text: $0) }
                    ZStack(alignment: .leading) {
                        Self.text(display.line, size: 13.5)
                            .fixedSize(horizontal: false, vertical: true)
                            .id(display.stepKey ?? "")
                            .transition(reduceMotion ? .identity : .asymmetric(
                                insertion: .opacity.combined(with: .offset(y: 6)), removal: .identity))
                    }
                    .animation(reduceMotion ? nil : .easeOut(duration: 0.25), value: display.stepKey)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                // One element for VoiceOver; the stop button stays a button of its own.
                .accessibilityElement(children: .combine)
                if display.canStop {
                    Button(L.chat.interrupt) { chat.stopRound() }
                        .buttonStyle(CardButtonStyle(kind: .secondary, compact: true))
                } else if display.stopSent {
                    Text(L.task.stopped)
                        .font(.geist(13.5, .medium))
                        .foregroundStyle(Palette.ink2)
                        .padding(.horizontal, 12)
                        .frame(minHeight: 30)
                        .overlay(RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous).strokeBorder(Palette.line, lineWidth: 1))
                }
            }
            ForEach(Array(display.relays.enumerated()), id: \.offset) { _, line in
                Self.text(line, size: 13, faint: true)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.leading, 22)
                    .transition(reduceMotion ? .identity : .opacity.combined(with: .offset(y: 6)))
            }
        }
        .animation(reduceMotion ? nil : .easeOut(duration: 0.25), value: display.relays.count)
        .padding(.vertical, 10)
    }

    @ViewBuilder
    private func indicator(_ indicator: ProgressDisplay.Indicator, scale: CGFloat, stroke: CGFloat, drawing: Bool) -> some View {
        Group {
            switch indicator {
            case .spinner:
                Spinner()
            case .waiting:
                Circle().fill(Palette.amber).frame(width: 7, height: 7)
            case .done:
                ZStack {
                    Image(systemName: "checkmark").font(.geist(11, .semibold))
                        .opacity(drawing ? 0 : 1)
                    if drawing {
                        CompletionCheck().trim(from: 0, to: stroke)
                            .stroke(style: StrokeStyle(lineWidth: 1.5, lineCap: .round, lineJoin: .round))
                            .frame(width: 11, height: 11)
                    }
                }
                .foregroundStyle(Palette.ink2).scaleEffect(scale)
            case .stopped:
                Image(systemName: "stop.fill").font(.system(size: 9)).foregroundStyle(Palette.ink2)
            case .paused:
                Image(systemName: "pause.fill").font(.system(size: 9)).foregroundStyle(Palette.ink2)
            case .failed:
                Circle().fill(Palette.danger).frame(width: 7, height: 7)
            }
        }
        .frame(width: 14, height: 14)
        // The line itself says what happened.
        .accessibilityHidden(true)
    }

    /// Spans as one `Text`: times and task numbers in Geist Mono, the latest step in a lighter weight.
    static func text(_ spans: [ProgressDisplay.Span], size: CGFloat, faint: Bool = false) -> Text {
        spans.reduce(Text(verbatim: "")) { text, span in
            let pale = faint || span.faint
            let font: Font = span.mono ? .geistMono(size - 0.5, pale ? .regular : .medium) : .geist(size, pale ? .regular : .medium)
            return text + Text(verbatim: span.text).font(font).foregroundStyle(Palette.ink2)
        }
    }
}
