import SwiftUI
import UIKit

/// What a tap on a task page's header shows: the whole title, then what the task spent by seat and model (/// 老板在  定「按单统计花费」). Without usage (an older server, nothing read yet) only the title, as before.
struct TaskTitlePopover: View {
    let title: String
    let usage: TaskUsage?
    /// For Claude's and Codex's quota, the task's own account first; none shows nothing.
    var task: TaskSummary? = nil
    var seats: SeatsModel? = nil
    private var quota: [QuotaFormat.Line] {
        seats.map { QuotaFormat.lines($0.quota, first: QuotaFormat.provider(model: task?.actual?.model, seat: task?.seat)) } ?? []
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                Text(verbatim: title)
                    .font(.geist(15)).foregroundStyle(Palette.inkStrong)
                    .fixedSize(horizontal: false, vertical: true)
                if !quota.isEmpty { QuotaLines(lines: quota) }
                if let usage { TaskUsageParts(usage: usage) }
            }
            .padding(14)
        }
        .frame(maxWidth: 340)
        .presentationCompactAdaptation(.popover)
        .task { await seats?.loadStatus() }
    }
}

/// The task page's second header line: state, number and age, then the session's context now, red past 300K
/// (: 老板 read the total that stood there as the context); the total is in the popover.
struct TaskHeaderMeta: View {
    let task: TaskSummary
    /// Claude's and Codex's quota: the account this task runs on adds "额度 42%", red from 80%.
    var seats: SeatsModel? = nil
    private var quota: [QuotaAccount] { seats?.quota ?? [] }

    var body: some View {
        TimelineView(.periodic(from: .now, by: 60)) { context in
            let ink = task.hasError ? Palette.danger : Palette.ink2
            let meta = ([task.statusWord, "#\(task.id)"] + (task.lastAt.map { [RelativeTime.short($0, now: context.date)] } ?? []))
                .joined(separator: " · ")
            var line = Text(verbatim: meta).foregroundStyle(ink)
            if let usage = task.usage, let used = usage.contextShort {
                line = line + Text(verbatim: " · ").foregroundStyle(ink)
                    + Text(verbatim: used).foregroundStyle(usage.contextOver ? Palette.danger : ink)
            }
            if let share = QuotaFormat.short(quota, provider: QuotaFormat.provider(model: task.actual?.model, seat: task.seat), now: context.date) {
                line = line + Text(verbatim: " · ").foregroundStyle(ink)
                    + Text(verbatim: share.text).foregroundStyle(share.warn ? Palette.danger : ink)
            }
            return line.font(.geist(11)).lineLimit(1)
        }
        // The home page reads the quota too, so only when that is over 5 minutes old.
        .task { if let seats, seats.syncedAt.map({ Date().timeIntervalSince($0) > 300 }) ?? true { await seats.loadStatus() } }
    }
}

struct TaskCurrentHeader: View {
    let task: TaskSummary?
    let id: Int
    let chat: ChatModel
    @Binding var showTitle: Bool

    private var title: String { task?.title ?? "#\(id)" }

    var body: some View {
        VStack(spacing: 1) {
            Button { showTitle = true } label: {
                Text(verbatim: title).font(.geist(15, .semibold)).foregroundStyle(Palette.inkStrong)
                    .lineLimit(1).truncationMode(.tail)
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(.isHeader)
            .popover(isPresented: $showTitle) { TaskTitlePopover(title: title, usage: task?.usage, task: task, seats: chat.seats) }
            if let task {
                if task.activity?.why == nil {
                    TaskNowLine(task: task)
                }
                TaskHeaderMeta(task: task, seats: chat.seats)
            }
        }
        .padding(.horizontal, 6)
    }
}

struct TaskOwnerActions: View {
    let task: TaskSummary
    let model: TaskPanelModel
    let chat: ChatModel
    @Binding var childRecord: TaskChild?
    var deliveryNotice: (DeferredText?) -> Void
    var focusDeliveryDraft: () -> Void
    var requestClose: (TaskActivityWho) -> Void
    @State private var terminalTask: Int? = nil

    var body: some View {
        TaskNowLine(task: task, busy: model.busy) { action in
            guard let activity = task.activity, let who = activity.who, who.id > 0 else { return }
            if action.method == "client", action.path == "/api/tasks/\(who.id)" {
                switch action.id {
                case "terminal": terminalTask = who.id
                case "new-task": chat.hand(.newTask(action.body?.text ?? ""))
                case "reply-item":
                    if let ref = action.messageId {
                        chat.drafts.task(who.id).replying = TaskReply(ref: ref, kind: "report", text: action.body?.text, quote: action.body?.text)
                    }
                    if who.id == task.id { focusDeliveryDraft() } else { chat.openTask(who.id) }
                default: break
                }
            } else if action.method == "open", action.path == "/api/tasks/\(who.id)", who.id != task.id {
                childRecord = TaskChild(id: who.id, title: who.title, column: "you", reason: activity.reason ?? "")
            } else if action.method == "POST", action.path == "/api/tasks/\(who.id)/close" {
                requestClose(who)
            } else if action.messageId != nil {
                resolveDelivery(action, target: who.id)
            } else {
                Task {
                    _ = await model.actOnTask(action, target: who.id)
                    await chat.refreshTasks()
                }
            }
        }
        .fullScreenCover(isPresented: Binding(
            get: { terminalTask != nil },
            set: { if !$0 { terminalTask = nil } }
        )) {
            if let target = terminalTask {
                LiveTerminalView(client: chat.client, panel: target == model.id ? model : TaskPanelModel(client: chat.client, id: target))
            }
        }
    }
    private func resolveDelivery(_ action: TaskActivityAction, target: Int) {
        let box = chat.drafts.task(target)
        if action.id == "withdraw", (!box.blank || !box.images.images.isEmpty) {
            deliveryNotice(DeferredText(L.task.clearBoxFirst))
            return
        }
        Task {
            if let back = await model.resolveDelivery(action) {
                deliveryNotice(nil)
                if !back.text.isEmpty { box.text = box.blank ? back.text : box.text + "\n\n" + back.text }
                back.attachments.forEach { box.images.add(model.imageLoader($0)) }
                if target == model.id { focusDeliveryDraft() }
            }
            await chat.refreshTasks()
        }
    }
}

/// The line under the title: what the task is doing now, as the server reads the same facts and rules as
/// the list's columns. Nothing from an older server.
struct TaskNowLine: View {
    let task: TaskSummary
    var busy = false
    var onAction: ((TaskActivityAction) -> Void)? = nil

    var body: some View {
        TimelineView(.periodic(from: .now, by: 60)) { context in
            if let text = TaskNowText.make(task, now: context.date) {
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 5) {
                        if task.activity?.why == nil {
                            Text(verbatim: L.task.nowLabel).font(.geist(10.5)).foregroundStyle(Palette.ink3).lineLimit(1)
                        }
                        Text(verbatim: text).font(.geist(11)).foregroundStyle(Palette.ink2)
                            .lineLimit(2).truncationMode(.tail)
                    }
                    if let onAction, let activity = task.activity, let who = activity.who, !activity.actions.isEmpty {
                        FlowLayout(spacing: 6) {
                            ForEach(activity.actions.filter { $0.id != "done" && $0.id != "copy-login" }) { action in
                                Button { onAction(action) } label: {
                                    Text(verbatim: action.path == "/api/tasks/\(who.id)/close"
                                        ? L.task.nowCloseTarget(who.id) : L.task.nowAction(action.id) ?? action.label)
                                        .font(.geist(11, .semibold))
                                        .padding(.vertical, 6).padding(.horizontal, 4)
                                        .contentShape(Rectangle())
                                }
                                .buttonStyle(.borderless)
                                .disabled(busy)
                            }
                        }
                    }
                }
            }
        }
    }
}

/// What the now line says: 做完了 / Heya 在做：步骤 / 后台在跑：什么 · 多久 / 在等 #子任务（它此刻） /
/// 轮到你：几张卡或要你定 / 多久没动静 / 在等别的.
enum TaskNowText {
    static func make(_ task: TaskSummary, now: Date) -> String? {
        guard let a = task.activity else { return nil }
        let nowMs = Int64(now.timeIntervalSince1970 * 1000)
        switch a.kind {
        case "done": return L.task.nowDone
        case "working": return a.step.map { L.task.nowWorking($0) } ?? L.task.nowWorkingNoStep
        case "background":
            guard let label = a.label, let startedAt = a.startedAt else { return nil }
            return L.task.nowBackground(label, TaskBackgroundText.elapsed(nowMs - startedAt))
        case "child":
            guard let id = a.id else { return nil }
            let state = childState(a, nowMs: nowMs)
            return state.isEmpty ? L.task.nowChildNoState(id) : L.task.nowChild(id, state)
        case "you":
            if let why = a.why, !why.isEmpty { return L.task.nowYouWhy(why) }
            if let cards = a.cards, cards > 0 { return L.task.nowYouCards(cards) }
            if a.decide == true { return L.task.nowYouDecide }
            if a.reason == "do" { return L.task.nowYouDo }
            return L.task.nowYou
        case "quiet":
            let minutes = a.since.map { Int(max(0, nowMs - $0) / 60_000) } ?? a.minutes ?? 0
            if a.moreChildren ?? 0 > 0, let why = a.why, !why.isEmpty { return L.task.nowYouWhy(why) }
            if a.since != nil, let who = a.who {
                let age = L.task.nowElapsedMinutes(minutes)
                let why = a.reason == "long-command" ? L.task.nowCommandStuck(age) : L.task.nowStuck(age)
                return L.task.nowYouWhy(who.id == task.id ? why : L.task.nowSubtaskWhy(who.id, why))
            }
            let elapsed = TaskBackgroundText.elapsed(Int64(minutes) * 60_000)
            if a.stuck == true { return L.task.nowStuck(elapsed) }
            // Under 15 minutes nothing is running and it is not done: it stopped, it is not "Heya is working".
            return minutes < 15 ? L.task.nowStopped(elapsed) : L.task.nowQuiet(elapsed)
        case "waiting": return L.task.nowWaiting
        default: return nil
        }
    }

    /// What the child a task waits on does now, in the card's own words: what it left running, else its step.
    private static func childState(_ a: TaskActivity, nowMs: Int64) -> String {
        if let item = a.background.first {
            return L.task.nowBackground(item.label, TaskBackgroundText.elapsed(nowMs - item.startedAt))
        }
        if let step = a.step, !step.isEmpty { return L.task.nowChildStep(step) }
        return ""
    }
}

/// The quota block in the header's popover: one row per account and window, what is used and when it resets;
/// a reading over 30 minutes old says when it was read.
struct QuotaLines: View {
    let lines: [QuotaFormat.Line]

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Rectangle().fill(Palette.line).frame(height: 1)
            ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                VStack(alignment: .leading, spacing: 2) {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(verbatim: line.title).font(.geist(13)).foregroundStyle(Palette.ink)
                        Spacer(minLength: 4)
                        Text(verbatim: line.used).font(.geist(12.5)).foregroundStyle(line.warn ? Palette.danger : Palette.ink)
                    }
                    let note = [line.reset, line.age].filter { !$0.isEmpty }.joined(separator: " · ")
                    if !note.isEmpty {
                        Text(verbatim: note).font(.geist(11.5)).foregroundStyle(Palette.ink2)
                    }
                }
                .accessibilityElement(children: .combine)
            }
        }
    }
}

/// The context the header shows, then the total and each group: where (the task or a dispatch), seat and model, its
/// tokens and time.
struct TaskUsageParts: View {
    let usage: TaskUsage

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Rectangle().fill(Palette.line).frame(height: 1)
            if let line = usage.contextLine {
                Text(verbatim: line).font(.geist(13)).foregroundStyle(usage.contextOver ? Palette.danger : Palette.ink)
            }
            Text(verbatim: usage.summary).font(.geist(13, .semibold)).foregroundStyle(Palette.ink)
                .fixedSize(horizontal: false, vertical: true)
            if let cost = usage.costLine {
                Text(verbatim: cost).font(.geist(13)).foregroundStyle(Palette.ink)
                    .fixedSize(horizontal: false, vertical: true)
            }
            ForEach(Array(usage.parts.enumerated()), id: \.offset) { _, part in
                VStack(alignment: .leading, spacing: 2) {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(verbatim: part.name).font(.geist(13)).foregroundStyle(Palette.ink)
                            .fixedSize(horizontal: false, vertical: true)
                        Spacer(minLength: 4)
                        Text(verbatim: part.total).font(.geist(12.5)).foregroundStyle(Palette.ink)
                    }
                    Text(verbatim: part.detail).font(.geist(11.5)).foregroundStyle(Palette.ink2)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .accessibilityElement(children: .combine)
            }
            if let note = usage.costNote {
                Text(verbatim: note).font(.geist(11.5)).foregroundStyle(Palette.ink2)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}
