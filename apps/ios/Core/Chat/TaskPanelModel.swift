import Foundation
import Observation

@MainActor @Observable
final class TaskPanelModel {
    let client: APIClient
    let id: Int
    private(set) var detail: TaskDetail?
    private var notice: ChatNotice?
    var message: String? { notice?.text }
    private(set) var busy = false
    /// Retained verbatim after a failed attempt, even if the editor is subsequently changed.
    private(set) var pending: TaskMessage?
    private let images = TaskImages()
    /// The report already acknowledged, so the page's polling sends it once.
    private var seenReport: String?

    /// The timeline is read from this time on, once a search result older than the last 50 asked for it.
    var from: Int64?

    /// The buzz and sound for what a read brought: a new number each time, for the page to play.
    private(set) var buzz: TaskAlertEvent?
    private var alertWatch = TaskAlertWatch()
    private var alertRebase = false
    private var alertLogged: TaskAlertState?

    /// Back on the page from the background: the next read only becomes the baseline, as what came while away is
    /// on the page as the owner looks (codex-sol 评审).
    func rebaseAlerts() { alertRebase = true }

    /// What this phone kept of each task.
    private let records: TaskRecords?
    /// `detail` is what this phone kept from an earlier visit, not yet read again from heya.
    private(set) var stale = false

    /// A task read here before opens on what was kept, at once; heya is read behind it (heya restarting or the
    /// Mac busy left the page a blank spinner for tens of seconds).
    init(client: APIClient, id: Int, records: TaskRecords? = nil) {
        self.client = client
        self.id = id
        self.records = records
        if let kept = records?.detail(id) { detail = kept; stale = true; openedOnKept = true }
    }

    /// The line under the page came from a failed refresh: the next good refresh takes it away, so a relay
    /// blip does not leave 「网络断了」 standing after the connection is back.
    private var refreshNotice: ChatNotice?

    /// For `RelayTrace`: the page's first read of heya, timed once.
    private var firstRead: UInt64? = RelayTrace.now()
    private var openedOnKept = false
    /// Reads are numbered: one asked while the task ran and answered after a later one does not put Running back
    /// over the idle record, which hid「按建议做」.
    private var reads = 0
    private var shownRead = 0

    func refresh() async {
        reads += 1
        let read = reads
        defer {
            if let began = firstRead {
                firstRead = nil
                RelayTrace.log("task-page first-read ms=\(RelayTrace.ms(since: began)) kept=\(openedOnKept) ok=\(!stale && detail != nil)")
            }
        }
        do {
            let from = self.from
            let value = try await client.taskRecord(id: id, from: from)
            try Task.checkCancellation()
            guard read > shownRead else { return }
            shownRead = read
            // heya's timeline replaces the kept one whole: nothing twice, nothing out of order.
            detail = value.detail
            stale = false
            noteAlert(TaskAlertState(id: id, detail: value.detail, stale: false, from: from))
            if from == nil { records?.keep(id, data: value.data) }
            if let stale = refreshNotice, notice == stale { notice = nil }
            refreshNotice = nil
            await markSeen(value.detail.task)
        } catch is CancellationError {} catch let error where read > shownRead { shownRead = read; show(error, taskRead: true); refreshNotice = notice } catch {}
    }

    private func noteAlert(_ state: TaskAlertState) {
        // What each read decided, once per change (  and no buzz): read back with
        // `devicectl device copy from … relay-trace.log`.
        if state != alertLogged {
            alertLogged = state
            RelayTrace.log("task-alert task=\(id) rebase=\(alertRebase) status=\(state.status ?? "-") state=\(state.state ?? "-") last=\(state.lastIncoming.map(String.init) ?? "-")")
        }
        if alertRebase { alertWatch.rebase(state); alertRebase = false; return }
        guard let kind = alertWatch.see(state) else { return }
        RelayTrace.log("task-alert task=\(id) alert=\(kind)")
        buzz = TaskAlertEvent(kind: kind, serial: (buzz?.serial ?? 0) + 1)
    }

    /// The quiet line while the page shows what was kept: reading heya, or heya not answering (then not the
    /// red line of a failed refresh). nil once heya answered.
    var staleLine: String? {
        guard stale else { return nil }
        return refreshNotice == nil ? L.task.updating : L.task.staleRecord
    }

    /// Still reading heya over a kept record, not yet failed: the page draws stand-ins for it, not a line.
    var updating: Bool { stale && refreshNotice == nil }

    /// The red line under the page: not a failed refresh while the kept record shows, `staleLine` says that.
    var alert: String? { stale && notice == refreshNotice ? nil : message }

    /// Opening the task reads its new report, as on the Mac; a failure only leaves it marked new.
    private func markSeen(_ task: TaskSummary) async {
        guard task.unseen, let report = task.latestReportId, report != seenReport else { return }
        do {
            try await client.markTaskSeen(id: id, report: report)
            seenReport = report
        } catch {}
    }

    func send(_ text: String, images selectedImages: [PreparedImage] = [], reply: TaskReply? = nil, source: TaskMessageSource = .action) async -> Bool {
        guard let attempt = startSend(text, selectedImages, reply, source: source) else { return false }
        return await attempt.value
    }

    /// Starts a composer send synchronously so its draft leaves the box on the same tap.
    func sendFromDraft(_ draft: TaskDraft) -> Task<Bool, Never>? {
        guard !draft.images.preparing else { return nil }
        return startSend(draft.text, draft.images.ready, draft.replying, source: .composer, draft: draft)
    }

    private func startSend(_ text: String, _ selectedImages: [PreparedImage], _ reply: TaskReply?,
                           source: TaskMessageSource, draft: TaskDraft? = nil) -> Task<Bool, Never>? {
        guard !busy, pending != nil || detail?.task.canSend == true else { return nil }
        let request = pending ?? TaskMessage(clientId: UUID().uuidString.lowercased(), text: text, source: source, reply: reply?.ref, quote: reply?.quote)
        let requestImages = pending == nil ? selectedImages : images.images
        guard (!request.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !requestImages.isEmpty),
              request.text.unicodeScalars.count <= 10000 else { notice = .taskMessageLength; return nil }
        if pending == nil { images.set(selectedImages) }

        // Retrying an earlier request can leave a different message in the box.
        let clearedDraft = request.source == source && request.text == text && request.reply == reply?.ref
            && request.quote == reply?.quote && requestImages == selectedImages ? draft : nil
        pending = request
        busy = true
        if let clearedDraft {
            clearedDraft.text = ""
            clearedDraft.images.clear()
            clearedDraft.replying = nil
            clearedDraft.editing = nil
        }
        return Task {
            defer { busy = false }
            let sent = await deliver(request)
            if !sent, let draft = clearedDraft, draft.text.isEmpty, draft.images.images.isEmpty,
               draft.replying == nil, draft.editing == nil {
                draft.text = text
                draft.images.restore(selectedImages)
                draft.replying = reply
            }
            return sent
        }
    }

    private func deliver(_ request: TaskMessage) async -> Bool {
        do {
            let result: TaskMutation
            while true {
                do {
                    let ids = try await images.upload(client: client)
                    result = try await client.sendTaskMessage(id: id, clientId: request.clientId, text: request.text, attachments: ids, reply: request.reply, quote: request.quote, source: request.source)
                    break
                } catch { if !images.resetAfterConflict(error) { throw error } }
            }
            if result.isConflict {
                notice = .taskConflict(result.status ?? "", reopen: false)
                pending = nil
                await refresh()
                return false
            }

            pending = nil
            images.set([])
            notice = nil
            await refresh()
            return true
        } catch let api as APIError where api.status == 409 && api.code == "reply" {
            // The report it answers is gone (or another task's): nothing went in.
            notice = .taskReplyGone
            pending = nil
            return false
        } catch { show(error); return false }
    }

    /// Undoes a step or the turn; the owner's words and, for a whole turn, its images, for the box.
    func undo(_ offer: TaskUndo) async -> Withdrawn? {
        guard !busy else { return nil }
        busy = true
        defer { busy = false }
        do {
            let result = try await client.undoTask(id: id, offer: offer)
            guard let text = result.text else { throw APIError.badResponse }
            notice = nil
            await refresh()
            return Withdrawn(text: text, attachments: result.attachments ?? [])
        } catch { show(error); return nil }
    }

    /// Fetches an image a withdrawn or undone message carried, to go back in the box.
    func imageLoader(_ attachment: String) -> () async throws -> Data {
        { [client] in try await client.downloadAttachment(id: attachment) }
    }

    /// Reports whose 「交给 heya」 went to heya, by `ref`.
    private(set) var handedOff: Set<String> = []

    /// Sends heya the command a report hands to it (「类似的需要去主会话操作的，都改为按钮，
    /// 直接发送过去」): the click is the approval, so heya runs it without asking again.
    func handoff(_ entry: TaskTimelineEntry) async {
        guard !busy, let ref = entry.ref, let command = entry.handoff else { return }
        busy = true
        defer { busy = false }
        do {
            _ = try await client.sendMessage(clientId: UUID().uuidString.lowercased(), text: command, handoff: MessageHandoff(task: id, ref: ref))
            handedOff.insert(ref)
            notice = nil
        } catch let api as APIError where api.status == 409 && api.code == "handoff" {
            notice = .taskHandoffGone
        } catch { show(error) }
    }

    /// Whether the server took it, so Close can leave the page.
    @discardableResult
    func act(_ action: TaskAction, target: Int? = nil) async -> Bool {
        guard !busy else { return false }
        busy = true
        defer { busy = false }
        // Closing or stopping it is the owner's own doing: no buzz for the task winding down.
        let hush = (target == nil || target == id) && (action == .close || action == .stop)
        if hush { alertWatch.hush() }
        do {
            let result = try await client.taskAction(id: target ?? id, action: action)
            notice = result.isConflict ? .taskConflict(result.status ?? "", reopen: false) : nil
            if hush && result.isConflict { alertWatch.hush(false) }
            await refresh()
            return !result.isConflict
        } catch { if hush { alertWatch.hush(false) }; show(error); return false }
    }

    func resolveDelivery(_ action: TaskActivityAction) async -> Withdrawn? {
        guard !busy, let message = action.messageId, ["resend", "withdraw"].contains(action.id) else { return nil }
        busy = true
        defer { busy = false }
        do {
            let result: Withdrawn?
            if action.path == "/api/outbox/resolve", action.method == "POST" {
                result = try await client.resolveForwarded(id: message, action: action.id == "withdraw" ? "drop" : "retry")
            } else if let id = Int64(message), id > 0, action.id == "withdraw", action.method == "DELETE", action.path == "/api/queue/\(id)" {
                result = try await client.withdraw(queued: id)
            } else if let id = Int64(message), id > 0, action.id == "resend", action.method == "POST", action.path == "/api/queue/\(id)/now" {
                try await client.sendNow(queued: id)
                result = nil
            } else { return nil }
            notice = nil
            await refresh()
            return result
        } catch { show(error); return nil }
    }

    func actOnTask(_ action: TaskActivityAction, target: Int) async -> Bool {
        let prefix = "/api/tasks/\(target)/"
        guard !busy, target > 0, action.method == "POST", action.path.hasPrefix(prefix) else { return false }
        busy = true
        defer { busy = false }
        do {
            let result: TaskMutation
            switch String(action.path.dropFirst(prefix.count)) {
            case "messages":
                guard let text = action.body?.text, !text.isEmpty else { return false }
                result = try await client.sendTaskMessage(id: target, clientId: UUID().uuidString.lowercased(), text: text, source: .action)
            case "interrupt": result = try await client.interruptTask(id: target)
            default: return false
            }
            notice = result.isConflict ? .taskConflict(result.status ?? "", reopen: false) : nil
            await refresh()
            return !result.isConflict
        } catch { show(error); return false }
    }

    /// Opens a closed or stopped task again. When heya could not go on with the old conversation,
    /// the task goes on in a new one told what it did, and the page says so.
    func reopen() async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do {
            let result = try await client.taskAction(id: id, action: .reopen)
            if !result.isConflict { alertWatch.hush(false) }
            // A refusal that says why (its model cannot run on this computer) shows that, not a bare conflict.
            let note = result.note.flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 }
            notice = result.isConflict ? note.map(ChatNotice.content) ?? .taskConflict(result.status ?? "", reopen: true)
                : result.resumed == false ? note.map(ChatNotice.content) ?? .taskNewConversation : nil
            await refresh()
        } catch { show(error) }
    }

    /// ■: stops this turn only; the task, its workspace and session stay.
    /// When each task last asked to wake, across the detail page's models (one is made per visit).
    private static var warmedAt: [Int: Date] = [:]
    /// The owner is about to write: a task asleep starts waking now, so the words go in at once
    /// instead of after a 2–4 s wake. At most once a minute per task; a failure says nothing, the send still wakes it.
    func warm(now: Date = Date()) async {
        if let at = Self.warmedAt[id], now.timeIntervalSince(at) < 60 { return }
        Self.warmedAt[id] = now
        _ = try? await client.taskAction(id: id, action: .warm)
    }

    func interrupt() async -> Bool {
        guard !busy else { return false }
        busy = true
        defer { busy = false }
        do {
            let result = try await client.interruptTask(id: id)
            notice = result.isConflict ? .taskConflict(result.status ?? "", reopen: false) : nil
            await refresh()
            return !result.isConflict
        } catch { show(error); return false }
    }

    /// Another seat or tier for the task's next turn: the turn under way finishes on
    /// the old one. A new session (another kind) is told the task by heya; says so, as the owner loses nothing either way.
    /// `model`: one of the seat's models for this task only (as New task's Model); nil: the seat's own.
    /// `meteredOk`: the owner confirmed a seat billed by use, for this task and this switch only.
    func switchSeat(_ seat: String, effort: String?, model: String? = nil, meteredOk: Bool = false) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do {
            let result = try await client.switchTaskSeat(id: id, seat: seat, effort: effort, model: model, meteredOk: meteredOk)
            notice = !result.changed ? nil : result.resume ? .taskSwitchModel : .taskSwitchKind
            await refresh()
        } catch let api as APIError where api.status == 409 {
            notice = .taskSwitchEnded
            await refresh()
        } catch let api as APIError where Self.oldBackend(api, meteredOk: meteredOk) {
            notice = .taskSwitchOldBackend
        } catch let api as APIError where api.code == "lock-seat" {
            notice = .taskSwitchLocked
        } catch let api as APIError where api.status == 400 && api.code?.hasPrefix("seat") == true {
            notice = api.code == "seat-disabled" ? .taskSwitchDisabled : .taskSwitchUnavailable
        } catch { show(error) }
    }

    /// Another computer runs this task exactly: the model and tier picked on New task's table. The Mac
    /// keeps the choice and sends it there; the turn under way finishes on the old one.
    /// `meteredOk`: only a metered account runs it there and the owner confirmed; refused there it comes back
    /// as a report and the task stays on its model (selection-refused).
    func switchSelection(_ selection: TaskSelection, meteredOk: Bool = false) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do {
            let result = try await client.switchTaskSelection(id: id, selection: selection, meteredOk: meteredOk)
            notice = result.changed ? .taskSwitchThere : nil
            await refresh()
        } catch let api as APIError where api.status == 409 {
            notice = .taskSwitchEnded
            await refresh()
        } catch let api as APIError where Self.oldBackend(api, meteredOk: meteredOk) {
            notice = .taskSwitchOldBackend
        } catch let api as APIError where api.status == 400 {
            notice = .taskSwitchSelectionRefused
        } catch { show(error) }
    }

    /// A Mac's heya from before  knows no `meteredOk` and answers 400 `invalid` to the whole switch: said as an old
    /// version to update, only when this switch sent it (any other `invalid` keeps its own words).
    nonisolated static func oldBackend(_ error: APIError, meteredOk: Bool) -> Bool {
        meteredOk && error.status == 400 && error.code == "invalid"
    }

    /// The owner's last words to the task, to stop and write again: the
    /// turn stops and the words come back for the box; they stay in the timeline as they were.
    var lastOwnerEntry: TaskTimelineEntry? {
        detail?.timeline.last { $0.kind == "owner" && $0.status != "queued" }
    }

    /// Takes a queued message back; its text and images, for the box, or nil when it already went in (then says so).
    func withdraw(_ item: QueueItem) async -> Withdrawn? {
        do {
            let result = try await client.withdraw(queued: item.id)
            notice = nil
            return result
        } catch let api as APIError where api.status == 409 {
            notice = .taskAlreadySent
            return nil
        } catch { show(error); return nil }
    }

    /// Unpauses the task and sends what waits, interrupting a turn under way.
    func sendNow(_ item: QueueItem) async {
        do { try await client.sendNow(queued: item.id); notice = nil; await refresh() }
        catch let api as APIError where api.status == 409 { await refresh() }
        catch { show(error) }
    }

    private func show(_ error: Error, taskRead: Bool = false) {
        guard !(error is CancellationError) else { return }
        if let api = error as? APIError {
            if taskRead && api.status == 404 {
                notice = .taskTaskGone
                detail = nil; pending = nil; stale = false; records?.forget(id)
            } else { notice = .api(api) }
        } else { notice = .taskTaskLoadFailed }
    }
}
