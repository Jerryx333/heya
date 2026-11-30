import Foundation
import Observation

/// The chat page's state: events from history and the live stream, the owner's outgoing queue, the connection,
/// and (phase 2) cards, the pending list, the current round's progress and session changes.
///
/// On start it fetches the newest history page and opens the stream at the same time; IDs make the overlap
/// harmless. Reconnects resume with `Last-Event-ID`. A `reset` frame (cursor expired) drops everything and
/// fetches the newest page again.
@MainActor
@Observable
final class ChatModel {
    static let pageSize = 50
    /// The contract's limit for a message, in Unicode code points (what the server counts).
    static let maxMessageLength = 10000
    /// The contract's limit for a typed answer on a card.
    static let maxAnswerLength = 2000

    private(set) var timeline = Timeline()
    let seats: SeatsModel
    /// To-do and Research (the Review group).
    let review: ReviewModel
    /// The 要事 page, fetched again after the live frames that may change it.
    let highlights: HighlightsModel
    let queue: SendQueue
    private(set) var connection: LiveConnection.State = .idle
    private(set) var isLoadingOlder = false
    /// Why the latest page could not be fetched; cleared when it works.
    private var loadErrorNotice: ChatNotice?
    var loadError: String? { loadErrorNotice?.text }
    /// Bumped whenever rows are added at the bottom (live events, the owner's sends), not for older pages.
    private(set) var appendTick = 0

    /// The Mac this chat talks to, as the Heya account names it (the home page's 「Online · <Mac>」).
    var macName = "Mac"

    /// The main session's current round (SSE `progress`); nil when none runs.
    private(set) var progress: RoundProgress?
    /// Bumped on every `progress` frame.
    private(set) var progressTick = 0
    private(set) var taskSnapshot: [TaskSummary] = []
    /// The owner's messages not sent in yet, by conversation (the `queue` frame); empty from an older server.
    private(set) var serverQueue = QueueFrame()
    private(set) var tasksTick = 0
    /// Bumped on each new `taskSnapshot`, and on each `refreshTasks` call.
    @ObservationIgnored private var tasksVersion = 0
    @ObservationIgnored private var tasksFetchSeq = 0
    /// The server's clock minus ours, from `hello.serverTime`.
    private(set) var serverOffset: TimeInterval = 0
    /// Rounds (by `startedAt`) the owner stopped from this app.
    private(set) var stoppedRounds: Set<Int64> = []
    /// The latest `pending` frame; before one arrives the count comes from the fetched list.
    private(set) var pendingFrameCount: Int?
    /// The latest `GET /api/pending`.
    private(set) var pendingItems: [PendingItem] = []
    /// The pending list while it is open.
    private(set) var inbox: PendingInbox?
    /// Set while heya is switching to a new session.
    private(set) var rotation: RotationMark?
    /// Answers sent from here and their results, task titles, late answers.
    private(set) var cards = CardContext()
    /// heya's long replies to scheduled jobs the owner opened whole, by event; they show their start until then.
    private(set) var unfolded: Set<Int64> = []
    /// The words in the boxes (完整记录, New task, each task, the cards), kept when their page goes and when the App
    /// does.
    let drafts: Drafts
    /// What the owner has typed on each card, kept while rows scroll in and out of view (and in `drafts`).
    var cardDrafts: [CardKey: String] {
        get { drafts.cards }
        set { drafts.cards = newValue }
    }
    /// What the owner has ticked on each card.
    var cardSelections: [CardKey: Set<Int>] = [:]
    /// Pictures picked for the next message, shown above the field (at most four).
    private(set) var draftImages: [DraftImage] = []
    /// Why the last picked pictures could not be kept for sending.
    private var imageErrorNotice: ChatNotice?
    var imageError: String? { imageErrorNotice?.text }
    /// Attachment bytes for the pictures in the chat.
    let attachments: AttachmentCache
    /// What this phone last read of each task, for its page to open on.
    @ObservationIgnored let taskRecords: TaskRecords
    /// A card to scroll to and light once: from the pending list or a `heya://` link.
    private(set) var jumpRequest: JumpRequest?
    /// A task entry a search result opened: its task's page scrolls to it and lights it once.
    private(set) var findSpot: FindSpot?
    /// Bumped when a link wants the chat itself in view: whatever covers it closes.
    private(set) var showChatTick = 0
    var notificationPage: NotificationPageRequest?
    /// Rows for the list: shown events, then messages still on their way.
    var rows: [ChatRow] {
        ChatRow.build(timeline: timeline, queue: queue.items, delivered: queue.delivered, cards: cards, rotation: rotation)
    }

    /// Revoked, or not confirmed any more: the app has to leave the chat.
    @ObservationIgnored var onFatal: ((APIError) -> Void)?

    @ObservationIgnored let client: APIClient
    @ObservationIgnored private let live: LiveConnection
    @ObservationIgnored private let sleep: (TimeInterval) async throws -> Void
    @ObservationIgnored private let now: () -> Date
    @ObservationIgnored private var started = false
    @ObservationIgnored private var pendingTask: Task<Void, Never>?
    @ObservationIgnored private var pendingAgain = false
    @ObservationIgnored private var tasksTask: Task<Void, Never>?
    @ObservationIgnored private var tasksFetchedAt: Date?
    @ObservationIgnored private var needsLatest = true
    @ObservationIgnored private var loadingLatest = false
    /// Bumped on every reset, so pages requested before it are dropped.
    @ObservationIgnored private var generation = 0
    @ObservationIgnored private var retryTask: Task<Void, Never>?
    @ObservationIgnored private var linkTask: Task<Void, Never>?
    @ObservationIgnored private var jumpTask: Task<Void, Never>?
    /// Jumps waiting for their card's event to come in.
    @ObservationIgnored private var eventWaiters: [(eventId: Int64, key: UUID, continuation: CheckedContinuation<Bool, Never>)] = []
    /// Waiting for the newest page (a link opened before it came).
    @ObservationIgnored private var latestWaiters: [CheckedContinuation<Void, Never>] = []

    init(client: APIClient, queue: SendQueue, sleep: @escaping (TimeInterval) async throws -> Void,
         now: @escaping () -> Date = Date.init, attachmentDirectory: URL = AttachmentCache.defaultDirectory,
         drafts: DraftStore = MemoryDraftStore(), taskRecords: TaskRecords = TaskRecords(directory: nil)) {
        self.client = client
        self.drafts = Drafts(store: drafts)
        self.taskRecords = taskRecords
        seats = SeatsModel(client: client)
        review = ReviewModel(client: client)
        highlights = HighlightsModel(client: client)
        self.queue = queue
        self.sleep = sleep
        self.now = now
        attachments = AttachmentCache(directory: attachmentDirectory) { try await client.downloadAttachment(id: $0) }
        live = LiveConnection(client: client, sleep: sleep, now: now)
        live.lastEventId = { [weak self] in self?.timeline.lastEventId }
        live.onState = { [weak self] in self?.connection = $0 }
        live.onItem = { [weak self] in self?.handle($0) }
        live.onFatal = { [weak self] in self?.fatal($0) }
    }

    #if DEBUG
    /// Static preview state. No live connection or send drain is started.
    func configureDesignDemo(events: [ChatEvent], pending: [PendingItem], tasks: [TaskSummary], progress: RoundProgress?, incompatibility: APIIncompatibility? = nil) {
        _ = timeline.merge(events)
        absorb(events)
        pendingItems = pending
        pendingFrameCount = pending.waitingCount
        taskSnapshot = tasks
        for task in tasks { cards.taskTitles[task.id] = task.title }
        self.progress = progress
        connection = incompatibility.map(LiveConnection.State.incompatible) ?? .live
    }
    #endif

    func start() {
        guard !started else { return }
        started = true
        live.start()
        Task { await loadLatest() }
        drainQueue()
    }

    func stop() {
        drafts.flush()
        started = false
        live.stop()
        highlights.stop()
        for task in [retryTask, pendingTask, tasksTask, linkTask, jumpTask] { task?.cancel() }
        (retryTask, pendingTask, tasksTask, linkTask, jumpTask) = (nil, nil, nil, nil, nil)
        for waiter in eventWaiters { endWait(waiter.key, found: false) }
        resumeLatestWaiters()
    }

    func reconnect() { live.reconnectNow() }
    /// Back in the foreground: reconnect at once instead of waiting out a back-off, and retry sends.
    func foreground() {
        guard started else { return }
        if connection != .live { live.reconnectNow() }
        if needsLatest { Task { await loadLatest() } }
        drainQueue()
    }

    /// In the background iOS will cut the stream anyway; close it cleanly. The words in the boxes go to disk now:
    /// iOS may end the App from here without a word.
    func background() {
        drafts.flush()
        guard started else { return }
        live.stop()
    }
    // MARK: Sending
    /// Queues the text, with the picked pictures, and shows it at once as "sending"; returns false if it cannot be
    /// sent at all. Pictures that could not be converted (and said so) are dropped with it.
    @discardableResult
    func send(_ draft: String) -> Bool {
        guard canSend(draft) else { return false }
        let images = readyImages
        guard case let .ok(text) = Self.check(draft, hasImages: !images.isEmpty) else { return false }
        if images.isEmpty {
            queue.enqueue(text, now: now(), command: Self.isCommand(text))
        } else {
            do {
                try queue.enqueue(text, images: images, now: now())
            } catch {
                imageErrorNotice = .chatImageSaveFailed
                return false
            }
            draftImages = []
        }
        imageErrorNotice = nil
        appendTick += 1
        drainQueue()
        return true
    }
    // MARK: Pictures

    var canAddImages: Bool { draftImages.count < ImagePrep.maxCount }

    /// A picked picture: shown at once, converted (HEIC to JPEG, at most 2048 pixels, 8 MiB) off the main thread.
    func addDraftImage(_ load: @escaping () async throws -> Data) {
        guard canAddImages else { return }
        let id = UUID()
        draftImages.append(DraftImage(id: id, state: .preparing))
        imageErrorNotice = nil
        draftLoads[id] = Task { [weak self] in
            let state: DraftImage.State
            do {
                let data = try await load()
                state = .ready(try await Task.detached(priority: .userInitiated) { try ImagePrep.prepare(data) }.value)
            } catch let error as ImagePrepError {
                state = .failed(error == .tooLarge ? "l10n:imageTooLarge" : "l10n:imageUnreadable")
            } catch {
                state = .failed("l10n:imageReadFailed")
            }
            self?.draftLoads.done(id); self?.setDraftImage(id, state)
        }
    }

    /// Removed: its read stops too (an iCloud original stops downloading).
    func removeDraftImage(_ id: UUID) { draftImages.removeAll { $0.id == id }; draftLoads.cancel(id) }
    private let draftLoads = DraftLoads()

    private func setDraftImage(_ id: UUID, _ state: DraftImage.State) {
        guard let at = draftImages.firstIndex(where: { $0.id == id }) else { return } // removed meanwhile
        draftImages[at].state = state
    }

    /// The stop button: `/stop`, and this round shows "已停下" from now on.
    func stopRound() {
        guard let progress, progress.phase.isRunning else { return }
        stoppedRounds.insert(progress.startedAt ?? 0)
        sendCommand("/stop")
    }

    /// Settings, "让 heya 重新开始": `/new` (the server waits for the current round if one runs).
    func restartSession() {
        sendCommand("/new")
    }

    func sendSeatCommand(_ name: String) {
        sendCommand("/seat " + name)
    }

    func sendEffortCommand(_ effort: String) {
        sendCommand("/effort " + effort)
    }

    private func sendCommand(_ text: String) {
        queue.enqueue(text, now: now(), command: true)
        appendTick += 1
        drainQueue()
    }

    func deleteFailed(_ clientId: String) {
        queue.remove(clientId: clientId)
    }

    /// Sends what is queued, in order; on a retryable failure tries again after the back-off.
    func drainQueue() {
        retryTask?.cancel()
        retryTask = nil
        guard client.versionGate?.refusal == nil else { return }
        let client = self.client
        let queue = self.queue
        let cache = attachments
        let refreshSeats = queue.items.contains { $0.text.hasPrefix("/seat ") || $0.text.hasPrefix("/effort ") }
        Task {
            let outcome = await queue.drain(
                send: { message in await Self.deliver(message, client: client, queue: queue, cache: cache) },
                anchor: { [weak self] in self?.timeline.lastEventId }
            )
            switch outcome {
            case .idle:
                if refreshSeats { await seats.load() }
            case .busy:
                break
            case let .retry(after):
                scheduleRetry(after: after)
            case let .stopped(error):
                fatal(error)
            }
        }
    }

    private func scheduleRetry(after delay: TimeInterval) {
        retryTask?.cancel()
        retryTask = Task { [weak self, sleep] in
            do { try await sleep(delay) } catch { return }
            guard !Task.isCancelled else { return }
            self?.drainQueue()
        }
    }
    // MARK: History
    /// Fetches the newest page when the model has none (at start and after a reset), retrying with the
    /// back-off until it works or the model stops. Only one runs at a time.
    func loadLatest() async {
        guard !loadingLatest else { return }
        loadingLatest = true
        defer { loadingLatest = false }
        var attempt = 0
        while needsLatest, started {
            let generation = self.generation
            do {
                let page = try await client.history(before: nil, limit: Self.pageSize)
                // A reset while this was in flight: that page is stale, fetch again.
                guard generation == self.generation else { continue }
                absorb(timeline.mergePage(page, requestedBefore: nil))
                needsLatest = false
                loadErrorNotice = nil
                resumeLatestWaiters()
            } catch {
                let api = error as? APIError
                if let api, api.isRevoked || api.isPending {
                    fatal(api)
                    return
                }
                loadErrorNotice = api.map(ChatNotice.api)
                do { try await sleep(max(api?.retryAfter ?? 0, Backoff.delay(attempt: attempt))) } catch { return }
                attempt += 1
            }
        }
    }

    /// The list reached its top: fetch the page before the oldest event held.
    func loadOlder() async {
        guard timeline.hasOlder, !isLoadingOlder, let before = timeline.oldestLoadedId else { return }
        isLoadingOlder = true
        defer { isLoadingOlder = false }
        let generation = self.generation
        do {
            let page = try await client.history(before: before, limit: Self.pageSize)
            guard generation == self.generation else { return }
            absorb(timeline.mergePage(page, requestedBefore: before))
        } catch let error as APIError {
            if error.isRevoked || error.isPending { fatal(error) }
        } catch {}
    }

    /// Loads older pages until `eventId` is in the timeline (for jumping to a card, or a message search found far
    /// back), at most 60 pages.
    func ensureLoaded(_ eventId: Int64) async -> Bool {
        var pages = 0
        while !timeline.contains(eventId), timeline.hasOlder, let oldest = timeline.oldestLoadedId, oldest > eventId, pages < 60 {
            await loadOlder()
            pages += 1
            if timeline.oldestLoadedId == oldest { break } // nothing came back
        }
        return timeline.contains(eventId)
    }

    /// Returns once the newest page is in (at once if it already is, or when the model stops).
    private func latestLoaded() async {
        guard needsLatest, started else { return }
        await withCheckedContinuation { latestWaiters.append($0) }
    }

    private func resumeLatestWaiters() {
        let waiters = latestWaiters
        latestWaiters = []
        for waiter in waiters { waiter.resume() }
    }

    /// Events just merged: the queue learns which messages arrived; task numbers on cards and replies get their titles.
    private func absorb(_ added: [ChatEvent]) {
        queue.acknowledge(added)
        noteTasks(added.compactMap { $0.approval?.task } + added.flatMap(\.tasks))
        for waiter in eventWaiters where timeline.contains(waiter.eventId) { endWait(waiter.key, found: true) }
    }
    // MARK: Live frames

    func handle(_ item: SSEItem) {
        guard case let .frame(frame) = item else { return } // `: ping` keeps the connection alive, nothing else
        if started { highlights.frame(frame.event, reported: frame.event == "tasks" && HighlightsModel.newReport(frame.data, before: taskSnapshot)) }
        switch frame.event {
        case "hello":
            guard let hello = try? JSONDecoder().decode(StreamHello.self, from: Data(frame.data.utf8)) else { return }
            if let last = timeline.lastEventId, hello.watermark < last {
                // The server has fewer events than we have seen: its table was replaced. Start over.
                resetLocal()
            } else {
                timeline.noteServerOldest(hello.oldest)
            }
            if let serverTime = hello.serverTime {
                serverOffset = Double(serverTime) / 1000 - now().timeIntervalSince1970
            }
            // Snapshots of the transient state follow; until then, what we had may be stale.
            progress = nil
            pendingFrameCount = nil
            if needsLatest { Task { await loadLatest() } }
            refreshPending()
            drainQueue()
        case "reset":
            resetLocal()
        case "event":
            guard let event = try? JSONDecoder().decode(ChatEvent.self, from: Data(frame.data.utf8)) else { return }
            let added = timeline.merge([event])
            guard !added.isEmpty else { return }
            absorb(added)
            if added.last?.id == timeline.lastEventId { appendTick += 1 }
        case "tasks":
            guard let list = try? JSONDecoder().decode(TaskList.self, from: Data(frame.data.utf8)) else { return }
            apply(tasks: list.tasks)
        case "queue":
            guard let frame = try? JSONDecoder().decode(QueueFrame.self, from: Data(frame.data.utf8)) else { return }
            serverQueue = frame
        case "progress":
            progress = RoundProgress.parse(frame.data)
            progressTick += 1
        case "pending":
            guard let count = PendingFrame.count(frame.data) else { return }
            let changed = count != pendingFrameCount
            pendingFrameCount = count
            if changed, count != pendingItems.waitingCount || inbox != nil { refreshPending() }
        case "session":
            switch SessionFrame.parse(frame.data) {
            case let .rotating(reason)?:
                // A reconnect repeats the snapshot: keep when it started.
                if rotation == nil { rotation = RotationMark(reason: reason, afterEventId: timeline.lastEventId, since: now()) }
            case .ready?:
                rotation = nil
                Task { await seats.load() }
            case nil:
                break
            }
        case "circle-throw":
            FeatureFrames.shared.post(frame.event, Data(frame.data.utf8)) // for the features' overlays
        default:
            break // frames of later versions
        }
    }
    // MARK: Pending list

    /// Fetches `GET /api/pending`; a call while one runs makes it fetch once more afterwards.
    func refreshPending() {
        guard started else { return }
        if pendingTask != nil {
            pendingAgain = true
            return
        }
        pendingTask = Task { [weak self] in
            await self?.fetchPending()
        }
    }

    private func fetchPending() async {
        repeat {
            pendingAgain = false
            do {
                let list = try await client.pending()
                pendingItems = list.items
                inbox?.refresh(with: list.items)
                noteTasks(list.items.compactMap { $0.approval?.task })
            } catch let error as APIError {
                if error.isRevoked || error.isPending {
                    pendingTask = nil
                    fatal(error)
                    return
                }
                if error.status == 404 { pendingItems = [] } // a server without phase 2
                inbox?.refresh(with: pendingItems)
            } catch {
                break // cancelled
            }
        } while pendingAgain && !Task.isCancelled
        // A cancelled fetch was already let go by `stop()`; a newer one may run by now.
        if !Task.isCancelled { pendingTask = nil }
    }

    /// Opens the list with what is known and fetches it again.
    func openInbox() {
        inbox = PendingInbox(items: pendingItems, loading: true)
        refreshPending()
        if !started { inbox?.refresh(with: pendingItems) }
    }

    func closeInbox() {
        inbox = nil
    }

    /// The list's cards with their current state (the same state as in the chat).
    var inboxCards: [CardItem] {
        guard let inbox else { return [] }
        let book = CardBook(timeline: timeline)
        return inbox.entries.map { entry in
            asked(by: entry.item.task, ChatRow.item(entry.content, eventId: entry.item.eventId, createdAt: entry.item.createdAt,
                                                    outlet: entry.item.outlet, book: book, context: cards,
                                                    serverAnswered: entry.item.answered, gone: !inbox.loading && !inbox.isListed(entry.key)))
        }
    }

    /// The cards a task is waiting on, from the latest `GET /api/pending`: answered in place on the task's page.
    func pendingCard(_ item: PendingItem) -> CardItem? {
        item.card.map { ChatRow.item($0, eventId: item.eventId, createdAt: item.createdAt, outlet: item.outlet,
                                    book: CardBook(timeline: timeline), context: cards, serverAnswered: item.answered) }
    }

    func taskCards(_ task: Int) -> [CardItem] {
        let book = CardBook(timeline: timeline)
        return pendingItems.filter { $0.task == task }.compactMap { item in
            item.card.map { asked(by: task, ChatRow.item($0, eventId: item.eventId, createdAt: item.createdAt, outlet: item.outlet,
                                                         book: book, context: cards, serverAnswered: item.answered, gone: false)) }
        }
    }

    /// A question a task asked says so on its first line, with the task's title when known.
    private func asked(by task: Int?, _ card: CardItem) -> CardItem {
        guard let task, case .question = card.content else { return card }
        var card = card
        card.askingTask = task
        card.taskTitle = card.taskTitle ?? cards.taskTitles[task]
        return card
    }

    /// Opens a long reply whole, or folds it back to its start.
    func toggleFold(_ eventId: Int64) {
        if unfolded.remove(eventId) == nil { unfolded.insert(eventId) }
    }

    /// Opens where a search result is: the main chat at its message (a long reply whole, as the match may be past
    /// its start), a task, or a task at its entry.
    func openFind(_ target: Find.Target) {
        switch target {
        case let .chatEvent(id, folded):
            if folded { unfolded.insert(id) }
            showMessage(id)
        case let .task(id):
            openTask(id)
        case let .taskEntry(task, index):
            findSpot = FindSpot(task: task, index: index)
            openTask(task)
        case let .taskAt(task, at, kind):
            findSpot = FindSpot(task: task, at: at, kind: kind)
            openTask(task)
        }
    }

    /// The task's page has scrolled to the search result.
    func clearFindSpot() { findSpot = nil }

    /// The task a chat line asked to open, and a tick the tab bar follows to show it.
    private(set) var taskToOpen: Int?
    var openChildren: Set<Int> = [] // child rows open on their parents' pages; one opened elsewhere shows there
    private(set) var openTaskTick = 0
    /// 要事's 回复 or 开新任务 on its way to its box, taken there once; newTaskTick brings the New task tab.
    private(set) var handoff: HighlightHandoff?
    private(set) var newTaskTick = 0
    func hand(_ handoff: HighlightHandoff) {
        self.handoff = handoff
        if case .newTask = handoff { newTaskTick += 1 }
    }
    /// The handoff when `wanted` is for this box, cleared.
    func takeHandoff(_ wanted: (HighlightHandoff) -> Bool) -> HighlightHandoff? {
        guard let handoff, wanted(handoff) else { return nil }
        self.handoff = nil
        return handoff
    }
    func openTask(_ id: Int) {
        taskToOpen = id
        openTaskTick += 1
    }

    /// The chat comes to the front and scrolls to the owner's message `eventId`, lit once (a task entry heya added
    /// because of it). The jump waits a moment: a chat tab never opened yet has to be there to see it.
    func showMessage(_ eventId: Int64) {
        closeInbox()
        showChatTick += 1
        linkTask?.cancel()
        linkTask = Task { [weak self] in
            try? await self?.sleep(0.15)
            guard let self, !Task.isCancelled else { return }
            self.requestJump(to: eventId)
        }
    }
    // MARK: Jumps and links

    /// How long a jump waits for its card's event to come in.
    static let jumpWait: TimeInterval = 5

    /// Scrolls to the card of `eventId` and lights it. The server can list a card that the stream has not
    /// brought yet: a reminder woke the app and the backlog is still on its way. Then the jump waits for it, a
    /// few seconds at most. A card older than everything held is paged back to by the chat.
    func requestJump(to eventId: Int64) {
        jumpTask?.cancel()
        jumpTask = nil
        if timeline.contains(eventId) || eventId < (timeline.lastEventId ?? 0) {
            jumpRequest = JumpRequest(eventId: eventId)
            return
        }
        jumpTask = Task { [weak self] in
            guard let self, await self.arrival(of: eventId, within: Self.jumpWait), !Task.isCancelled else { return }
            self.jumpRequest = JumpRequest(eventId: eventId)
        }
    }

    /// True once the timeline holds `eventId`; false after `seconds`, or when the model stops.
    private func arrival(of eventId: Int64, within seconds: TimeInterval) async -> Bool {
        if timeline.contains(eventId) { return true }
        let key = UUID()
        let timer = Task { [weak self] in
            try? await self?.sleep(seconds)
            self?.endWait(key, found: false)
        }
        defer { timer.cancel() }
        return await withCheckedContinuation { continuation in
            eventWaiters.append((eventId, key, continuation))
        }
    }

    private func endWait(_ key: UUID, found: Bool) {
        guard let index = eventWaiters.firstIndex(where: { $0.key == key }) else { return }
        eventWaiters.remove(at: index).continuation.resume(returning: found)
    }

    /// `heya://approval/<id>`, `heya://question/<id>`: the chat comes to the front; if the card still waits for the
    /// owner (it is in `GET /api/pending`), the chat scrolls to it and lights it. Otherwise only the chat opens.
    func open(_ link: DeepLink) {
        closeInbox()
        showChatTick += 1
        linkTask?.cancel()
        linkTask = Task { [weak self] in await self?.follow(link) }
    }

    private func follow(_ link: DeepLink) async {
        await latestLoaded()
        guard !Task.isCancelled, started else { return }
        let items: [PendingItem]
        do {
            items = try await client.pending().items
        } catch let error as APIError {
            if error.isRevoked || error.isPending { fatal(error) }
            return
        } catch {
            return
        }
        guard !Task.isCancelled else { return }
        pendingItems = items
        let matches = items.filter { $0.target == link.target && $0.id == link.id }
        // A question: the first sub-question still unanswered, or else its first.
        let match = matches.filter { !$0.answered }.min { ($0.index ?? 0) < ($1.index ?? 0) }
            ?? matches.min { ($0.index ?? 0) < ($1.index ?? 0) }
        guard let eventId = match?.eventId else { return }
        requestJump(to: eventId)
    }

    func answer(_ card: CardItem, selected: [Int], summary: String) {
        guard case let .question(info) = card.content else { return }
        if card.state.phase == .ended {
            sendLate(card, info, answer: summary)
            return
        }
        guard card.state.phase.isOpen else { return }
        submit(card, expect: "answered", summary: summary) { client in
            try await client.answerQuestion(id: info.id, QuestionAnswer(index: info.index, selected: selected))
        }
    }

    /// The round ended: the answer goes out as a new message quoting the question (contract 2b).
    func sendLate(_ card: CardItem, _ info: QuestionInfo, answer: String) {
        guard cards.late[card.key] == nil else { return }
        let (text, quoted) = CardText.lateAnswer(question: info.item.question, answer: answer)
        let message = queue.enqueue(text, now: now(), quote: MessageQuote(id: info.id, index: info.index),
                                    quoted: quoted.isEmpty ? nil : quoted)
        if !quoted.isEmpty { cards.quotedByClientId[message.clientId] = quoted }
        cards.late[card.key] = answer
        cardDrafts[card.key] = nil
        cardSelections[card.key] = nil
        appendTick += 1
        drainQueue()
    }

    func submit(_ card: CardItem, expect: String, summary: String, planning: Bool = false, imageCount: Int = 0, agreed: Bool = false,
                        _ call: @escaping (APIClient) async throws -> CardSubmitResult) {
        let key = card.key
        guard !cards.submitting.contains(key) else { return }
        cards.submitting.insert(key)
        cards.errors[key] = nil
        cards.errorNotices[key] = nil
        let client = self.client
        Task { [weak self] in
            let result: Result<CardSubmitResult, Error>
            do { result = .success(try await call(client)) } catch { result = .failure(error) }
            self?.finishSubmit(key, expect: expect, summary: summary, planning: planning, imageCount: imageCount, agreed: agreed, result)
        }
    }

    func finishSubmit(_ key: CardKey, expect: String, summary: String, planning: Bool, imageCount: Int, agreed: Bool, _ result: Result<CardSubmitResult, Error>) {
        cards.submitting.remove(key)
        switch result {
        case let .success(.decided(status)):
            record(key, status: status, text: nil)
            if status == expect, key.target == .question {
                cards.local[key]?.answer = summary
                cards.local[key]?.planning = planning
                cards.local[key]?.imageCount = imageCount
                cards.local[key]?.agreed = agreed
            }
            cardDrafts[key] = nil
            cardSelections[key] = nil
            refreshAfterAnswerIfOffline()
        case let .success(.conflict(status, text)):
            // The server's line for the decision that won, when it sends one; otherwise the decision event says it.
            record(key, status: status, text: text)
            refreshAfterAnswerIfOffline()
        case let .failure(error as APIError) where error.isRevoked || error.isPending:
            fatal(error)
        case let .failure(error as APIError) where error.status == 404:
            record(key, status: "gone", text: nil)
        case let .failure(error):
            guard !(error is CancellationError) else { return }
            cards.errorNotices[key] = .send(error as? APIError)
        }
    }


    /// A card answered while the stream is down: Home's Needs you reads the pending list and the tasks, which only
    /// the stream would bring.
    func refreshAfterAnswerIfOffline() {
        guard connection != .live else { return }
        refreshPending()
        Task { [weak self] in await self?.refreshTasks(offlineOnly: true) }
    }

    func record(_ key: CardKey, status: String, text: String?) {
        let anchor = CardBook(timeline: timeline).latestDecision(key)?.eventId
        cards.local[key] = LocalCardResult(status: status, text: text, decisionAnchor: anchor, seenThrough: timeline.lastEventId)
    }
    // MARK: Status and tasks
    /// Settings, "状态".
    func fetchStatus() async throws -> StatusReport {
        do {
            return try await client.status()
        } catch let error as APIError {
            if error.isRevoked || error.isPending { fatal(error) }
            throw error
        }
    }
    /// The task list over HTTP while the stream is down, so Home drops a task answered from its page (    /// 「我已经回复了 但是还提示我」, heya had just restarted). Only the latest call writes, and only if no list
    /// came in while it ran ( codex-sol 评审).
    /// Live too, `offlineOnly` false: after words to a task and on Home again, as a live-looking stream that brought no
    /// list left an answered task in Needs you (「已经回复过了，但是列表上还是显示 need you」).
    func refreshTasks(offlineOnly: Bool = false) async {
        guard started, !offlineOnly || connection != .live else { return }
        tasksFetchSeq += 1
        let seq = tasksFetchSeq, version = tasksVersion
        guard let tasks = try? await client.tasks(),
              started, !offlineOnly || connection != .live, seq == tasksFetchSeq, version == tasksVersion else { return }
        apply(tasks: tasks)
    }
    private func apply(tasks: [TaskSummary]) {
        taskSnapshot = tasks
        tasksVersion += 1
        tasksTick += 1
        for task in tasks { cards.taskTitles[task.id] = task.title }
    }
    /// Looks up task titles for " · …" when a card names a task the app has not seen, at most every 30 s.
    private func noteTasks(_ numbers: [Int]) {
        guard started, numbers.contains(where: { cards.taskTitles[$0] == nil }), tasksTask == nil else { return }
        if let at = tasksFetchedAt, now().timeIntervalSince(at) < 30 { return }
        tasksFetchedAt = now()
        tasksTask = Task { [weak self] in
            guard let self else { return }
            if let tasks = try? await client.tasks() {
                for task in tasks where !task.title.isEmpty { cards.taskTitles[task.id] = task.title }
            }
            if !Task.isCancelled { tasksTask = nil }
        }
    }
    /// The server's `reset`: drop the local cache and fetch the newest page again.
    private func resetLocal() {
        timeline.reset()
        generation += 1
        needsLatest = true
        Task { await loadLatest() }
    }
    func fatal(_ error: APIError) {
        stop()
        onFatal?(error)
    }
}
