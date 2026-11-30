import SwiftUI

/// A feature with a tab of its own: its page, and over it the shell's word on the tasks, so the owner can
/// practise without wondering what waits. On entering, a line on top says what
/// waits; while a round goes on, only a dot in the corner when something new waits, never a popup; a finished round
/// says what came meanwhile. The page never reads tasks: all of this is drawn here, from the home page's lists.
struct FeatureTab: View {
    let feature: HeyaFeature
    let context: FeatureContext
    let chat: ChatModel
    let watch: FeatureWatch?
    /// Go and look: the shell opens the one need, or Home.
    let onOpen: () -> Void

    var body: some View {
        let lists = HomeLists.make(tasks: chat.taskSnapshot, pending: chat.pendingItems)
        feature.page(context)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .safeAreaInset(edge: .top, spacing: 0) {
                if let watch, let line = line(watch, lists) {
                    Button(action: onOpen) {
                        HStack(spacing: 8) {
                            Image(systemName: line.icon).font(.geist(13, .semibold)).accessibilityHidden(true)
                            Text(line.text).font(.geist(13.5, .medium)).lineLimit(2)
                            Spacer(minLength: 4)
                            if line.tappable {
                                Image(systemName: "chevron.right").font(.geist(12, .semibold)).foregroundStyle(Palette.ink2)
                                    .accessibilityHidden(true)
                            }
                        }
                        .foregroundStyle(line.strong ? Palette.inkStrong : Palette.ink2)
                        .padding(.horizontal, 16).frame(minHeight: 36)
                        .background(line.strong ? Palette.accentSoft : Palette.nav)
                        .overlay(alignment: .bottom) { Rectangle().fill(Palette.line).frame(height: 1 / UIScreen.main.scale) }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(!line.tappable)
                    .accessibilityHint(line.tappable ? L.home.openWaiting : "")
                }
            }
            .overlay(alignment: .topTrailing) {
                if let watch, watch.phase == .practising, case let count = watch.newNeeds(lists), count > 0 {
                    Button(action: onOpen) {
                        HStack(spacing: 4) {
                            Circle().fill(Palette.accent).frame(width: 8, height: 8)
                            Text(verbatim: "\(count)").font(.geist(12, .semibold)).foregroundStyle(Palette.inkStrong)
                        }
                        .padding(.horizontal, 8).frame(height: 24)
                        .background(Palette.card, in: Capsule())
                        .overlay(Capsule().stroke(Palette.line))
                    }
                    .buttonStyle(.plain)
                    .hitArea(width: 44, height: 44)
                    // Under the page's own top bar, at its right end: it covers neither the streak nor the gear.
                    .padding(.trailing, 12).padding(.top, 58)
                    .accessibilityLabel(L.home.newNeeds(count))
                    .transition(.opacity)
                }
            }
    }

    private struct Line { let text: String; let icon: String; let tappable: Bool; let strong: Bool }

    private func line(_ watch: FeatureWatch, _ lists: HomeLists) -> Line? {
        switch watch.phase {
        case .entered:
            let some = !lists.needs.isEmpty
            return Line(text: FeatureWatch.headline(lists), icon: some ? "tray" : "checkmark.circle", tappable: some, strong: some)
        case .practising:
            return nil
        case .finished:
            let news = watch.hasNews(lists: lists, tasks: chat.taskSnapshot)
            return Line(text: watch.summary(now: Date(), lists: lists, tasks: chat.taskSnapshot), icon: news ? "tray" : "checkmark.circle",
                        tappable: news || !lists.needs.isEmpty, strong: news)
        }
    }
}

/// What came while the owner practised, as they leave the tab: a line above the bar for a few seconds, tap to look.
struct FeatureLeaveNote: View {
    let text: String
    let onOpen: () -> Void

    var body: some View {
        Button(action: onOpen) {
            HStack(spacing: 8) {
                Text(text).font(.geist(13.5, .medium)).foregroundStyle(Palette.inkStrong).lineLimit(2)
                Spacer(minLength: 4)
                Image(systemName: "chevron.right").font(.geist(12, .semibold)).foregroundStyle(Palette.ink2).accessibilityHidden(true)
            }
            .padding(.horizontal, 14).frame(minHeight: 44)
            .background(Palette.card, in: RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous).stroke(Palette.line))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .padding(.horizontal, 12).padding(.bottom, 8)
        .accessibilityHint(L.home.openWaiting)
    }
}
