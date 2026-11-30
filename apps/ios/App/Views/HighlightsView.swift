import SwiftUI

/// 要事: only what matters, in place of the main chat, which moved to
/// Settings' 完整记录. Three parts and no composer: 待处理 (alerts standing, alert messages to mark seen, the cards no
/// task owns), 今日简报 (today's digests, folded to their first line) and 记录 (the routine jobs' last 7 days).
struct HighlightsView: View {
    let chat: ChatModel
    @Binding var path: [HomeRoute]
    @State private var autopilotOpen = false
    @Environment(\.scenePhase) private var scenePhase

    private var model: HighlightsModel { chat.highlights }

    #if DEBUG
    private static let demoBottom = DesignDemoView.argument("-HeyaDemoScroll") == "bottom"
    #else
    private static let demoBottom = false
    #endif

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                switch model.phase {
                case .loading:
                    HStack(spacing: 8) { Spinner(); Text(L.highlights.loading).font(.geist(15)).foregroundStyle(Palette.ink2) }
                        .frame(maxWidth: .infinity, minHeight: 120)
                case .outdated:
                    notice(L.highlights.oldMac, action: L.highlights.openHistory) { path.append(.chat) }
                case let .failed(message):
                    notice(message, action: L.highlights.retry) { Task { await model.load() } }
                case .ready:
                    if let error = model.error {
                        Text(verbatim: error).font(.geist(13.5)).foregroundStyle(Palette.danger)
                            .fixedSize(horizontal: false, vertical: true).padding(.top, 10)
                    }
                    pendingSection
                    Button(L.autopilot.report) { autopilotOpen = true }.padding(.top, 16)
                    digestSection
                    recordSection
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 24)
        }
        // Screenshots of the lower parts start at the bottom (`-HeyaDemoScroll bottom`, debug builds only).
        .defaultScrollAnchor(Self.demoBottom ? .bottom : nil)
        .sheet(isPresented: $autopilotOpen) {
            AutopilotReportView(client: chat.client) { path.append(.task($0)) }
        }
        .scrollDismissesKeyboard(.interactively)
        .font(.geist(16))
        .foregroundStyle(Palette.ink)
        .background(Palette.ground.ignoresSafeArea())
        .navigationTitle(L.home.highlights).navigationBarTitleDisplayMode(.inline)
        .refreshable { await model.load() }
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            await model.load()
        }
    }

    // MARK: 待处理

    @ViewBuilder private var pendingSection: some View {
        let cards = model.cards(chat)
        let count = model.data.pending.live.count + model.data.pending.alerts.count + cards.count
        HomeHeading(icon: "tray", title: L.highlights.pending, count: count > 0 ? count : nil)
        if model.pendingIsEmpty(cards: cards) {
            empty(L.highlights.nothingPending)
        } else {
            VStack(spacing: 10) {
                ForEach(model.data.pending.live) { LiveAlertCard(alert: $0) { try await chat.client.recheckClaudeAlert() } }
                ForEach(model.data.pending.alerts) { AlertCard(entry: $0, model: model, act: act) { path.append(.task($0)) } }
                ForEach(cards) { CardView(card: $0, chat: chat, inSheet: true) }
            }
        }
    }

    // MARK: 今日简报

    @ViewBuilder private var digestSection: some View {
        HomeHeading(icon: "doc.text", title: L.highlights.dailyDigest, count: model.data.digests.isEmpty ? nil : model.data.digests.count)
        if model.data.digests.isEmpty {
            empty(L.highlights.noDigest)
        } else {
            VStack(spacing: 10) {
                ForEach(model.data.digests) { DigestCard(entry: $0, model: model, act: act) { path.append(.task($0)) } }
            }
        }
    }

    // MARK: 记录

    @ViewBuilder private var recordSection: some View {
        HomeHeading(icon: "clock", title: L.highlights.records, count: nil)
        if model.data.records.isEmpty {
            empty(L.highlights.noRecords)
        } else {
            NavGroup {
                ForEach(model.data.records) { RecordRow(entry: $0, model: model, act: act) { path.append(.task($0)) } }
            }
        }
    }

    // MARK: Parts

    /// 回复 and 开新任务 under an open digest or record: only the box they open is filled.
    private func act(_ action: HighlightAction, _ entry: HighlightEntry, _ title: String) {
        switch action {
        case .reply:
            let handoff = HighlightHandoff.reply(entry, fallbackTitle: title, tasks: chat.taskSnapshot)
            chat.hand(handoff)
            if case let .task(id, _) = handoff { path.append(.task(id)) } else { path.append(.chat) }
        case .newTask:
            chat.hand(.newTask(entry, fallbackTitle: title))
        }
    }

    private func empty(_ text: String) -> some View {
        Text(verbatim: text).font(.geist(15)).foregroundStyle(Palette.ink2)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).padding(.leading, 2)
    }

    private func notice(_ text: String, action: String, _ run: @escaping () -> Void) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(verbatim: text).font(.geist(16)).foregroundStyle(Palette.ink).fixedSize(horizontal: false, vertical: true)
            Button(action, action: run).buttonStyle(CardButtonStyle(kind: .secondary))
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .cardStyle()
        .padding(.top, 16)
    }
}

/// An alert standing now (the `alerts` frame's): it goes when the problem does; the owner cannot dismiss it.
private struct LiveAlertCard: View {
    let alert: LiveAlert
    let recheck: () async throws -> Void
    @State private var checking = false
    @State private var failed = false

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: "exclamationmark.triangle").font(.geist(15, .semibold))
                .foregroundStyle(alert.level == "warn" ? Palette.ink2 : Palette.danger).padding(.top, 2)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(verbatim: alert.level == "warn" ? L.highlights.reminder : L.highlights.blocked)
                        .font(.geist(12.5, .medium)).foregroundStyle(alert.level == "warn" ? Palette.ink2 : Palette.danger)
                    Spacer(minLength: 6)
                    if let since = alert.since {
                        Text(verbatim: HighlightTime.label(Date(timeIntervalSince1970: Double(since) / 1000)))
                            .font(.geistMono(11.5)).foregroundStyle(Palette.ink2)
                    }
                }
                Text(verbatim: alert.title).font(.geist(16, .semibold)).foregroundStyle(Palette.inkStrong)
                    .fixedSize(horizontal: false, vertical: true)
                if let fix = alert.actions.contains("copy-login") ? L.highlights.terminalLogin : alert.fix {
                    Text(verbatim: fix).font(.geist(14)).foregroundStyle(Palette.ink2).fixedSize(horizontal: false, vertical: true)
                }
                if alert.actions.contains("recheck-claude") {
                    Button(L.highlights.recheck) {
                        checking = true
                        failed = false
                        Task {
                            defer { checking = false }
                            do { try await recheck() } catch { failed = true }
                        }
                    }.disabled(checking)
                    if failed { Text(L.highlights.recheckFailed).foregroundStyle(Palette.danger) }
                }
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .cardStyle()
        .accessibilityElement(children: .combine)
    }
}

/// An alert message: its time and first line, opened whole on a tap, and 「知道了」 to take it off the list. Open (or one
/// that has nothing more to open), it takes 回复 and 开新任务 like a digest (: an alert asking for a decision had
/// nowhere to be answered).
private struct AlertCard: View {
    let entry: HighlightEntry
    let model: HighlightsModel
    let act: (HighlightAction, HighlightEntry, String) -> Void
    let openTask: (Int) -> Void

    var body: some View {
        let key = HighlightsModel.key("alert", entry)
        let open = model.expanded.contains(key)
        let busy = model.dismissing.contains(entry.id)
        VStack(alignment: .leading, spacing: 8) {
            Button { model.toggle(key) } label: {
                EntryHead(time: HighlightTime.label(entry.date), title: entry.title, line: entry.line, open: open, canOpen: entry.text != entry.line)
            }
            .buttonStyle(PressStyle())
            .disabled(entry.text == entry.line)
            if open { MarkdownText(source: entry.text) }
            if open || entry.text == entry.line { HighlightActions { act($0, entry, L.highlights.reminder) } }
            if let error = model.dismissErrors[entry.id] {
                Text(verbatim: error).font(.geist(13)).foregroundStyle(Palette.danger).fixedSize(horizontal: false, vertical: true)
            }
            HStack {
                // A task's scheduled run that flagged a problem: its task.
                if let task = entry.task { InTaskLink(task: task, open: openTask) }
                Spacer()
                Button { Task { await model.dismiss(entry) } } label: {
                    HStack(spacing: 6) {
                        if busy { ProgressView().controlSize(.mini) }
                        Text(L.highlights.gotIt)
                    }
                }
                .buttonStyle(CardButtonStyle(kind: .secondary, compact: true))
                .disabled(busy)
                .accessibilityHint(L.highlights.dismissHint)
            }
        }
        .padding(.horizontal, 14).padding(.vertical, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .cardStyle()
    }
}

/// A digest: its name and first line, folded until tapped; open, the whole message in Markdown. One that ran in a task
/// links to it.
private struct DigestCard: View {
    let entry: HighlightEntry
    let model: HighlightsModel
    let act: (HighlightAction, HighlightEntry, String) -> Void
    let openTask: (Int) -> Void

    var body: some View {
        let key = HighlightsModel.key("digest", entry)
        let open = model.expanded.contains(key)
        VStack(alignment: .leading, spacing: 10) {
            Button { model.toggle(key) } label: {
                EntryHead(time: HighlightTime.label(entry.date), title: entry.title ?? L.highlights.briefing, line: open ? "" : entry.line, open: open, canOpen: true)
            }
            .buttonStyle(PressStyle())
            if open {
                Rectangle().fill(Palette.line).frame(height: 1)
                MarkdownText(source: entry.text)
                HighlightActions { act($0, entry, L.highlights.briefing) }
            }
            if let task = entry.task { InTaskLink(task: task, open: openTask) }
        }
        .padding(.horizontal, 14).padding(.vertical, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .cardStyle()
    }
}

/// A record: time, name and first line in a row; a tap opens the whole message under it, and the task it ran in.
private struct RecordRow: View {
    let entry: HighlightEntry
    let model: HighlightsModel
    let act: (HighlightAction, HighlightEntry, String) -> Void
    let openTask: (Int) -> Void

    var body: some View {
        let key = HighlightsModel.key("record", entry)
        let open = model.expanded.contains(key)
        VStack(alignment: .leading, spacing: 8) {
            Button { model.toggle(key) } label: {
                EntryHead(time: HighlightTime.label(entry.date), title: entry.title ?? L.highlights.records, line: open ? "" : entry.line, open: open, canOpen: true)
                    .padding(.horizontal, 14).padding(.vertical, 12)
            }
            .buttonStyle(RowButtonStyle())
            if open {
                MarkdownText(source: entry.text).padding(.horizontal, 14)
                HighlightActions { act($0, entry, L.highlights.records) }.padding(.horizontal, 14).padding(.bottom, entry.task == nil ? 12 : 0)
                if let task = entry.task { InTaskLink(task: task, open: openTask).padding(.horizontal, 14).padding(.bottom, 4) }
            }
        }
    }
}

enum HighlightAction { case reply, newTask }

/// 回复 and 开新任务, side by side under an open entry.
private struct HighlightActions: View {
    let act: (HighlightAction) -> Void

    var body: some View {
        HStack(spacing: 10) {
            Button(L.highlights.reply) { act(.reply) }
                .accessibilityHint(L.highlights.replyHint)
            Button(L.highlights.newTask) { act(.newTask) }
                .accessibilityHint(L.highlights.newTaskHint)
        }
        .buttonStyle(OutlineButtonStyle())
        .frame(minHeight: 44)
    }
}

/// 「在任务 #N」 under a scheduled job that ran in a task: it opens the task, where the turn and its report are.
private struct InTaskLink: View {
    let task: Int
    let open: (Int) -> Void

    var body: some View {
        Button { open(task) } label: {
            HStack(spacing: 4) {
                Text(verbatim: L.highlights.inTask(task))
                Image(systemName: "chevron.right").font(.geist(11, .semibold)).accessibilityHidden(true)
            }
            .font(.geist(14)).foregroundStyle(Palette.ink2)
            .frame(minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(PressStyle())
        .accessibilityHint(L.task.openTaskHint)
    }
}

/// The head of an entry: the time, the name when it has one, the first line, and a chevron when it opens.
private struct EntryHead: View {
    let time: String
    let title: String?
    let line: String
    let open: Bool
    let canOpen: Bool

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(verbatim: time).font(.geistMono(12)).foregroundStyle(Palette.ink2)
                    if let title {
                        Text(verbatim: title).font(.geist(15.5, .semibold)).foregroundStyle(Palette.inkStrong)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                if !line.isEmpty {
                    Text(verbatim: line).font(.geist(title == nil ? 15.5 : 14.5)).foregroundStyle(title == nil ? Palette.inkStrong : Palette.ink2)
                        .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                }
            }
            Spacer(minLength: 4)
            if canOpen {
                Image(systemName: open ? "chevron.up" : "chevron.down").font(.geist(12, .semibold)).foregroundStyle(Palette.ink2)
                    .padding(.top, 3).accessibilityHidden(true)
            }
        }
        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityHint(canOpen ? (open ? L.chat.collapse : L.chat.expandFull) : "")
    }
}
