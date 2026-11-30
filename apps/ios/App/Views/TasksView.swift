import SwiftUI

/// A task, as on the Mac: title and state on top, Close at the
/// right; the timeline (the owner's words on the right with what the turn did with them, reports with how long
/// they took and the replies they offer, heya's notes as muted lines); then what waits on the owner, what it does
/// now and left running, the queue, the box and the seat line.
struct TaskDetailView: View {
    let chat: ChatModel
    /// A subtask's conversation in a sheet over its parent's page: it stays there instead of turning into
    /// its parent's page.
    var embedded = false
    @Binding var path: [HomeRoute]
    @State private var model: TaskPanelModel
    @State private var viewing: PictureViewing?
    @State private var closeTarget: TaskActivityWho?
    @State private var undoConfirm: TaskUndo?
    @State private var showUndoReason = false
    @State private var note: DeferredText?
    @State private var sentTick = 0
    /// How tall the cards waiting on the owner are: past a cap they scroll, so the box stays on screen.
    @State private var cardsHeight: CGFloat = 0
    /// The child whose whole record is over the page, opened from its card on the board.
    @State private var childRecord: TaskChild?
    /// The page shown: the conversation, or the subtasks board.
    @State private var board = false
    @State private var topBarTracking = TaskTopBarTracking()
    @State private var topBarHidden = false
    @State private var topBarHeight: CGFloat = 44
    @State private var keyboardVisible = false
    @Environment(\.dismiss) private var dismiss
    /// 做完了 unfolded on the board; a finished child opened from elsewhere opens it.
    @State private var doneOpen = false
    /// The page came from Needs you with a child asking: its first read opens the board, but a card that
    /// arrives while the page is open does not flip it away from the conversation.
    @State private var checkedNeedsOnOpen = false
    @State private var nearEnd = true
    @State private var showTitle = false
    @State private var jumpTick = 0
    /// A report to scroll to, from the line above the owner's words that answered it.
    @State private var jumpRef: String?
    @State private var finding = false
    /// The entry a search result lit, and its token.
    @State private var lit: FindSpot?
    /// Each task whose 后台在跑 lines the owner folded with a tap (as the Mac).
    @State private var backgroundFolded: Set<Int> = []
    /// The page has waited on heya long enough to say so under a kept record; a quick answer says nothing.
    @State private var patient = false
    @FocusState private var focused: Bool
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    init(chat: ChatModel, id: Int, path: Binding<[HomeRoute]>, embedded: Bool = false) {
        self.chat = chat
        self.embedded = embedded
        _path = path
        _model = State(initialValue: TaskPanelModel(client: chat.client, id: id, records: chat.taskRecords))
        #if DEBUG
        // The design demo opens the board page straight for its screenshot.
        if DesignDemoView.page == "children-board" || DesignDemoView.page == "topbar-board" { _board = State(initialValue: true) }
        #endif
    }

    /// What is in this task's box, kept for it when the page goes and comes back, the words also when the App does
    ///: see `Drafts`.
    private var held: TaskDraft { chat.drafts.task(model.id) }
    private var draft: String {
        get { held.text }
        nonmutating set { held.text = newValue }
    }
    private var images: ImageDraft { held.images }
    /// The owner's words being written again after ■: when they were said.
    private var editing: Int64? {
        get { held.editing }
        nonmutating set { held.editing = newValue }
    }
    /// The report (or heya's word on one) the words in the box answer.
    private var replying: TaskReply? {
        get { held.replying }
        nonmutating set { held.replying = newValue }
    }

    private var queue: QueueView { chat.serverQueue.task(model.id) }
    private var task: TaskSummary? { model.detail?.task }
    /// A turn is under way: ■ in the empty box, Queue when written in (a paused queue is not work).
    private var working: Bool { task?.status == "running" && !queue.paused }
    /// From `held.blank`, not the words: reading them here would redraw the page on every key.
    private var empty: Bool { held.blank && images.images.isEmpty }
    /// Scrolled up to read, the box empty: the footer folds to one line with ↓ to the latest (    /// 「可查看的区域有点小了」, plan B); at the end, or once writing, it is whole again.
    private var reading: Bool { !nearEnd && !focused && empty && editing == nil && replying == nil }

    /// The subtasks a task started, and their groups.
    private var children: [TaskChild] { task?.children ?? [] }
    private var counts: TaskBoardCounts { TaskBoardCounts(children: children) }
    /// The cards this task's page shows: those under a listed child, and the rest by themselves.
    private var parted: (alone: [CardItem], under: [Int: [CardItem]]) { chat.taskCards(model.id, listing: children) }

    /// The conversation page: the timeline and the footer with the cards, the fold line and the box.
    private var conversation: some View {
        VStack(spacing: 0) {
            ScrollViewReader { proxy in
                ScrollView {
                    // Not lazy: rows measured late left the page blank when the keyboard went down (                    // 「输入法下去了就空白了」).
                    VStack(alignment: .leading, spacing: 14) {
                        if let task {
                            TaskOrdersView(task: task)
                            TaskPlanView(task: task)
                        }
                        if let detail = model.detail {
                            TaskAutopilotControls.section(detail.autopilot, id: model.id, client: chat.client, stale: model.stale, refresh: model.refresh)
                            timeline(detail)
                            // A kept record shows while heya is read; once it takes a while, a stand-in for
                            // what may come, where it would come.
                            if patient, model.updating { TaskSkeleton(shape: .tail).transition(.opacity) }
                        }
                        else if model.message == nil { TaskSkeleton(shape: .page) }
                        Color.clear.frame(height: 1).id(Self.endID)
                    }
                    .padding(.horizontal, 18)
                    .padding(.vertical, 14)
                    .background(TaskTopBarScroll { y, content, visible, scrolling in
                        if !board { readTopBar(y, content, visible, scrolling) }
                    })
                }
                .modifier(ReadingFold(folded: !nearEnd) { near in
                    withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) { nearEnd = near }
                })
                .modifier(StayAtEnd(atEnd: nearEnd) {
                    if focused || keyboardVisible || !topBarTracking.isAnimating { toEnd(proxy) }
                })
                .defaultScrollAnchor(.bottom)
                .scrollDismissesKeyboard(.interactively)
                // A tap in the timeline puts the keyboard away, as on New task; alongside the rows' own taps.
                .simultaneousGesture(TapGesture().onEnded { focused = false })
                // Under a child's record the page holds its place (as the Mac): the heya's note of what was
                // said to the child arrives here meanwhile.
                .onChange(of: model.detail?.timeline.count) { _, _ in if childRecord == nil, !goToSpot(proxy) { toEnd(proxy) } }
                // A child has no page of its own: opened from anywhere, it is its parent's, on its board.
                // `initial`: a page kept from before has its detail, parent and all, as it opens (TaskPanelModel's kept record).
                .onChange(of: task?.parent, initial: true) { _, parent in
                    guard let parent, !embedded else { return }
                    chat.openChildren.insert(model.id)
                    path = HomeRoute.toParent(path, child: model.id, parent: parent)
                }
                .onChange(of: chat.findSpot) { _, _ in _ = goToSpot(proxy) }
                .onChange(of: sentTick) { toEnd(proxy) }
                // The stand-ins at the end come 1.5 s in: kept in sight when the page sat at its end.
                .onChange(of: patient && model.updating) { _, now in if now, nearEnd { toEnd(proxy) } }
                .onChange(of: jumpTick) { toEnd(proxy) }
                .onChange(of: focused) { _, now in if now { Task { await model.warm() } } else { toEnd(proxy) } }
                .onChange(of: jumpRef) { _, ref in
                    guard let ref else { return }
                    withAnimation(reduceMotion ? nil : .easeOut(duration: 0.25)) { proxy.scrollTo(ref, anchor: .top) }
                    jumpRef = nil
                }
            }
            footer
        }
    }

    /// The board page: the total bar and legend, the four groups, and the system pages' dots.
    private var boardPage: some View {
        VStack(spacing: 0) {
            TaskChildrenBoard(task: model.id, children: children,
                              cards: parted.under.mapValues { $0.filter { $0.state.phase.isOpen } }.filter { !$0.value.isEmpty },
                              chat: chat, doneOpen: $doneOpen, scrollSample: { y, content, visible, scrolling in
                                  if board { readTopBar(y, content, visible, scrolling) }
                              }) { childRecord = $0 }
            BoardPageDots(index: 1).padding(.bottom, 6)
        }
        .background(Palette.ground)
        // A card rises into the child's whole record.
        .sheet(item: $childRecord) { ChildRecordSheet(child: $0, chat: chat) }
    }

    var body: some View {
        let _ = PerfLog.hit("page")
        VStack(spacing: 0) {
            Rectangle().fill(Palette.line).frame(height: 1)
            // 老板,: with subtasks the page is two, the conversation and their board, swiped by the
            // system's page and picked by the segment. The conversation stays inside the TabView even with no
            // subtasks, so the box it holds keeps its focus when the first child arrives.
            if !children.isEmpty {
                TaskBoardTabs(selected: $board, counts: counts)
                    .padding(.horizontal, 12).padding(.top, 8)
            }
            TabView(selection: $board) {
                conversation.tag(false)
                if !children.isEmpty { boardPage.tag(true) }
            }
            .tabViewStyle(.page(indexDisplayMode: .never))
            .onChange(of: children.isEmpty) { _, empty in if empty { board = false } }
        }
        .padding(.top, embedded || topBarHidden ? 0 : topBarHeight)
        .overlay(alignment: .top) {
            if !embedded {
                detailTopBar
                    .background(GeometryReader { geometry in
                        // Measure at the source: content visibility must never depend on
                        // a preference reaching the outer page through its overlay.
                        Color.clear
                            .onChange(of: geometry.size.height, initial: true) { _, height in
                                topBarTracking.updateHeight(height, current: $topBarHeight, reduceMotion: reduceMotion)
                            }
                    })
                    .offset(y: reduceMotion ? 0 : (topBarHidden ? -topBarHeight : 0))
                    .opacity(reduceMotion && topBarHidden ? 0 : 1)
                    .animation(.easeInOut(duration: 0.3), value: topBarHidden)
                    .allowsHitTesting(!topBarHidden)
                    .accessibilityHidden(topBarHidden)
            }
        }
        .clipped()
        .font(.geist(16)).foregroundStyle(Palette.ink)
        .background(Palette.ground.ignoresSafeArea())
        .navigationTitle("")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.hidden, for: .navigationBar)
        .background { if !embedded { TaskBackSwipe().allowsHitTesting(false) } }
        .onChange(of: focused) { _, _ in showTopBar() }
        .onChange(of: board) { _, _ in showTopBar() }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in
            keyboardVisible = true
            showTopBar()
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in
            keyboardVisible = false
            showTopBar()
        }
        // A sheet from the bottom that names the task, says what closing does and keeps Cancel in reach (        // 2026-11-02「确认关闭也优化一下」: the menu hung off the toolbar over the timeline, see-through).
        // A locked task's model menu needs each maker's seats; read once, as the new-task page does.
        .task { if chat.seats.lockOptions == nil { await chat.seats.loadLockOptions() } }
        #if DEBUG
        .task { if DesignDemoView.argument("-HeyaDemoFocus") != nil { try? await Task.sleep(for: .seconds(4)); focused = true } }
        .task { if DesignDemoView.page == "closesheet" { try? await Task.sleep(for: .seconds(1)); closeTarget = TaskActivityWho(id: model.id, title: task?.title ?? "") } }
        #endif
        // A child opened from elsewhere (聊天里的任务块、通知、查找) is its parent's page, on its board;
        // one in 做完了 unfolds that group.
        .onChange(of: children.map(\.id), initial: true) { _, ids in
            let opened = ids.filter(chat.openChildren.contains)
            guard !opened.isEmpty else { return }
            chat.openChildren.subtract(opened)
            board = true
            if children.contains(where: { opened.contains($0.id) && $0.boardLane == "done" }) { doneOpen = true }
        }
        // From Needs you for a parent its child put there: the board is what the owner came to see (
        // review). Only the first read of the page does this; a card arriving later stays on the conversation.
        .onChange(of: task?.childNeeds.map(\.id) ?? [], initial: true) { _, needs in
            guard !checkedNeedsOnOpen, task != nil else { return }
            checkedNeedsOnOpen = true
            if !needs.isEmpty { board = true }
        }
        .sheet(item: $closeTarget) { target in
            CloseTaskSheet(title: "#\(target.id) \(target.title)") {
                closeTarget = nil
                Task {
                    let closed = await model.act(.close, target: target.id)
                    await chat.refreshTasks()
                    // The current task returns to Home when closed. A descendant leaves this page open.
                    if closed && target.id == model.id { path = [] }
                }
            } cancel: { closeTarget = nil }
        }
        .fullScreenCover(item: $viewing) { item in PictureViewer(viewing: item, cache: chat.attachments) { viewing = nil } }
        .sheet(isPresented: $finding) {
            FindSheet(chat: chat, place: .task(id: model.id, title: task?.title), timeline: model.detail?.timeline) { chat.openFind($0) }
        }
        // 要事's 回复: this task's report answered over the box.
        .onAppear(perform: takeHandoff)
        .onChange(of: chat.handoff) { takeHandoff() }
        // Something new came in or the turn ended while this page is open: a buzz and a sound, so the owner need not
        // watch it (「有新消息就震动一下，也支持声音提示」; both
        // can be turned off in Settings). TaskPanelModel decides on each read; opening a page or coming back to it alerts nothing.
        .onChange(of: model.buzz) { _, buzz in
            if let buzz { TaskAlertPlayer.play(buzz.kind) }
        }
        .task { try? await Task.sleep(for: .seconds(1.5)); patient = true }
        .task(id: scenePhase == .active && children.contains(where: { $0.boardLane == "running" })) {
            guard scenePhase == .active, children.contains(where: { $0.boardLane == "running" }) else { return }
            while !Task.isCancelled {
                await chat.seats.loadStatus()
                do { try await Task.sleep(for: .seconds(15)) } catch { return }
            }
        }
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            chat.refreshPending()
            if chat.seats.seats.isEmpty { await chat.seats.load() }
            model.rebaseAlerts()
            while !Task.isCancelled {
                await model.refresh()
                do { try await Task.sleep(for: .seconds(3)) } catch { return }
            }
        }
    }

    private static let endID = "end"

    /// Scrolls to the entry a search result named, once the timeline holds it, and lights it; false when there is
    /// none for this task.
    private func goToSpot(_ proxy: ScrollViewProxy) -> Bool {
        guard let spot = chat.findSpot, spot.task == model.id, let detail = model.detail else { return false }
        // One heya found, older than the timeline read: read from it on, and come back when it is in.
        if let at = spot.at, spot.index(in: detail.timeline) == nil, model.from.map({ $0 > at }) ?? true {
            model.from = at
            Task { await model.refresh() }
            return true
        }
        chat.clearFindSpot()
        guard let index = spot.index(in: detail.timeline) else { return false }
        let anchor = Self.anchor(detail.timeline[index], index)
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: 350_000_000) // the sheet slides away, the rows lay out
            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.3)) { proxy.scrollTo(anchor, anchor: .center) }
            lit = FindSpot(task: spot.task, index: index)
        }
        return true
    }

    /// The scroll ID of a timeline entry: a report's handle, or its place.
    static func anchor(_ entry: TaskTimelineEntry, _ index: Int) -> String {
        entry.noteLine == nil && entry.kind != "owner" ? entry.ref ?? "entry-\(index)" : "entry-\(index)"
    }

    private func toEnd(_ proxy: ScrollViewProxy) {
        Task { @MainActor in
            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.25)) { proxy.scrollTo(Self.endID, anchor: .bottom) }
        }
    }

    private func readTopBar(_ y: Double, _ content: Double, _ visible: Double, _ scrolling: Bool) {
        guard !embedded else { return }
        let next = topBarTracking.state.next(offset: y, barHeight: Double(topBarHeight), contentHeight: content,
                               visibleHeight: visible, scrolling: scrolling,
                               forcedVisible: focused || keyboardVisible)
        topBarTracking.state = next
        if next.hidden != topBarHidden {
            topBarTracking.beginAnimation()
            withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.3)) { topBarHidden = next.hidden }
        }
    }

    private func showTopBar() {
        topBarTracking.state = TaskTopBar()
        if topBarHidden { topBarTracking.beginAnimation() }
        withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.3)) { topBarHidden = false }
    }

    private var detailTopBar: some View {
        VStack(spacing: 0) {
            navigationRow
            if let task, task.activity?.why != nil {
                TaskOwnerActions(task: task, model: model, chat: chat, childRecord: $childRecord, deliveryNotice: { note = $0 }, focusDeliveryDraft: { focused = true }) { closeTarget = $0 }
                    .padding(.horizontal, 12).padding(.bottom, 5)
            }
        }
        .background(Palette.ground)
    }

    private var navigationRow: some View {
        HStack(spacing: 0) {
            Button { dismiss() } label: {
                Image(systemName: "chevron.left").font(.geist(17, .semibold))
                    .frame(width: 44, height: 44)
            }.accessibilityLabel(L.common.back)
            header.frame(maxWidth: .infinity)
            Button { focused = false; finding = true } label: {
                Image(systemName: "magnifyingglass").font(.geist(15)).frame(width: 44, height: 44)
            }.accessibilityLabel(L.find.searchConversation)
            if task?.canSend == true {
                LiveTerminalButton(client: chat.client, panel: model).frame(minWidth: 44, minHeight: 44)
                Button(L.common.close) { closeTarget = TaskActivityWho(id: model.id, title: task?.title ?? "") }
                    .frame(minWidth: 44, minHeight: 44).disabled(model.busy)
            } else if task?.canReopen == true {
                TaskReopenButton(model: model).frame(minWidth: 44, minHeight: 44)
            }
        }
        .buttonStyle(.plain)
        .foregroundStyle(Palette.ink)
        .padding(.trailing, 8)
        .frame(minHeight: 44)
    }

    // MARK: Header

    private var header: some View {
        TaskCurrentHeader(task: task, id: model.id, chat: chat, showTitle: $showTitle)
    }

    // MARK: Timeline

    /// The rows as a view of their own, drawn again only when what they show changed (: with them in this
    /// page's body, the keyboard, a send, the fold and going back each laid out every report's text again).
    private func timeline(_ detail: TaskDetail) -> some View {
        TaskTimeline(timeline: detail.timeline, waiting: Set(queue.items.map(\.id)), canSend: task?.canSend == true,
                     offers: task?.canSend == true && !working, busy: model.busy, canEdit: editing == nil,
                     lastOwnerAt: model.lastOwnerEntry?.at, handedOff: model.handedOff,
                     asked: TaskTurns.askedToDecide(detail, queued: queue.items.count), lit: lit,
                     day: Calendar.current.startOfDay(for: .now), cache: chat.attachments,
                     acts: TaskTimeline.Acts(
                        showCause: { chat.showMessage($0) }, edit: { entry in Task { await edit(entry) } },
                        jump: { jumpRef = $0 }, view: { viewing = PictureViewing(pictures: $0, start: $1) },
                        send: { send($0) }, answer: { replying = TaskReply($0, quote: $1); focused = true },
                        handoff: { entry in Task { await model.handoff(entry) } }))
            .equatable()
    }

    // MARK: Footer

    private var footer: some View {
        VStack(alignment: .leading, spacing: 8) {
            // A listed subtask's cards are under its card on the board; the rest by themselves.
            let cards = parted.alone.filter { $0.state.phase.isOpen }
            let childWaiting = parted.under.values.reduce(0) { $0 + $1.filter { $0.state.phase.isOpen }.count }
            if !cards.isEmpty {
                ScrollView {
                    VStack(spacing: 8) { ForEach(cards) { card in CardView(card: card, chat: chat, inSheet: true, showsSource: false) } }
                        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { cardsHeight = $0 }
                }
                .scrollBounceBehavior(.basedOnSize)
                .frame(height: min(cardsHeight, 360))
            }
            // What it does now, while reading or writing, is left to the state under the title.
            if let detail = model.detail, !reading, !focused {
                TimelineView(.periodic(from: .now, by: 1)) { context in
                    VStack(alignment: .leading, spacing: 6) {
                        if let step = TaskTurns.stepText(detail, now: context.date) {
                            HStack(spacing: 7) {
                                if detail.task.status == "running" { Spinner() }
                                Text(verbatim: step).font(.geist(11)).foregroundStyle(Palette.ink3).lineLimit(1)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                        }
                        background(detail.task, now: context.date)
                    }
                }
            }
            if let message = note?.value ?? model.alert {
                Text(verbatim: message).font(.geist(13)).foregroundStyle(Palette.danger)
            }
            // heya not answering over a kept record, said quietly; reading it shows in the timeline.
            if patient, !model.updating, let line = model.staleLine { Text(verbatim: line).font(.geist(13)).foregroundStyle(Palette.ink2) }
            if !queue.items.isEmpty { queueBar }
            // The tasks it started: one line over the box, turning to their board.
            if !children.isEmpty, !reading {
                BoardPageDots(index: 0).frame(maxWidth: .infinity)
                TaskChildrenFoldBar(counts: counts, waiting: childWaiting) { board = true }
            }
            if task?.canSend == true || model.detail == nil {
                if !reading { quickReplies }
                box
            }
        }
        .padding(.horizontal, 12).padding(.top, 8).padding(.bottom, 6)
        .background(Palette.ground)
        .overlay(alignment: .top) { Rectangle().fill(Palette.line).frame(height: 1) }
    }

    /// What the task left running, folded by a tap.
    @ViewBuilder private func background(_ task: TaskSummary, now: Date) -> some View {
        TaskBackgroundList(task: task, now: now, folded: Binding(
            get: { backgroundFolded.contains(task.id) },
            set: { if $0 { backgroundFolded.insert(task.id) } else { backgroundFolded.remove(task.id) } }))
    }

    /// What waits to go in: Edit puts it back in the box, Delete takes it back (the owner's only).
    private var queueBar: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                // What it waits on comes from the daemon, the same words as the Mac's.
                let waits = queue.waits(turnOpen: model.detail.map { TaskTurns.times($0.timeline).current != nil } ?? true)
                let count = queue.items.count
                Text(verbatim: waits == "paused" ? L.task.pausedCount(count) : waits == "waking" ? L.task.sendingCount(count) : L.task.queuedCount(count))
                    .font(.geist(11, .semibold)).foregroundStyle(Palette.ink2)
                Text(verbatim: waits == "paused" ? L.task.notSentYet : waits == "waking" ? L.task.wakingTask : waits == "step" ? L.task.nextStep : L.task.afterTurn)
                    .font(.geist(11)).foregroundStyle(Palette.ink3).lineLimit(1)
                Spacer(minLength: 0)
                if queue.paused, let first = queue.items.first {
                    Button(L.task.sendNow) { Task { await model.sendNow(first); await chat.refreshTasks(offlineOnly: true) } }.buttonStyle(CardButtonStyle(compact: true))
                }
            }
            ForEach(queue.items) { item in
                HStack(spacing: 8) {
                    Text(verbatim: item.text.isEmpty ? L.task.imageCount(item.attachments.count) : item.text)
                        .font(.geist(13.5)).foregroundStyle(Palette.ink).lineLimit(1)
                    Spacer(minLength: 6)
                    if item.canWithdraw {
                        Button(L.common.edit) { Task { await editQueued(item) } }.font(.geist(13, .medium)).foregroundStyle(Palette.accentInk)
                            .hitArea(width: 44, height: 32)
                        Button(L.common.delete) { Task { _ = await model.withdraw(item) } }.font(.geist(13, .medium)).foregroundStyle(Palette.ink2)
                            .hitArea(width: 44, height: 32)
                    }
                }
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 7)
        .cardStyle()
    }

    private var undoDisabled: Bool {
        model.busy || model.stale || model.detail?.undo?.supported != true || !draft.isEmpty || !images.images.isEmpty
    }
    private var undoReason: String {
        if model.busy || model.stale { return L.undo.reason("busy") }
        if !draft.isEmpty || !images.images.isEmpty { return L.undo.reason("draft-present") }
        return L.undo.reason(model.detail?.undo?.reason)
    }

    private func undoRound(_ offer: TaskUndo) {
        Task {
            if let back = await model.undo(offer), !back.text.isEmpty || !back.attachments.isEmpty {
                let text = back.text
                if !text.isEmpty { draft = draft.isEmpty ? text : text + "\n" + draft }
                back.attachments.forEach { images.add(model.imageLoader($0)) }
                replying = nil; editing = nil; focused = true
            }
            undoConfirm = nil
        }
    }

    // MARK: Box

    private var box: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let editing {
                HStack(spacing: 8) {
                    Image(systemName: "pencil").foregroundStyle(Palette.ink2).accessibilityHidden(true)
                    Text(verbatim: L.task.editingMessage(HomeTime.short(Date(timeIntervalSince1970: Double(editing) / 1000), now: .now)))
                        .font(.geist(13)).foregroundStyle(Palette.ink2).fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 6)
                    Button(L.common.cancel) { self.editing = nil; draft = ""; images.clear(); replying = nil }.buttonStyle(CardButtonStyle(compact: true))
                }
                .padding(.leading, 8).padding(.top, 4)
                Rectangle().fill(Palette.line).frame(height: 1)
            }
            if let replying {
                HStack(alignment: .top, spacing: 8) {
                    Image(systemName: "arrowshape.turn.up.left").font(.geist(13)).foregroundStyle(Palette.ink2)
                        .padding(.top, 2).accessibilityHidden(true)
                    Text(verbatim: replying.boxLine).font(.geist(13)).foregroundStyle(Palette.ink2)
                        .lineLimit(2).fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Button { self.replying = nil } label: {
                        Image(systemName: "xmark").font(.geist(13, .semibold)).foregroundStyle(Palette.ink2)
                            .frame(width: 32, height: 28).hitArea(width: 60, height: 12)
                    }
                    .buttonStyle(PressStyle())
                    .accessibilityLabel(L.task.cancelReply)
                }
                .padding(.leading, 8).padding(.top, 4)
                Rectangle().fill(Palette.line).frame(height: 1)
            }
            if !images.images.isEmpty { DraftStrip(images: images.images) { images.remove($0) }.padding(.leading, 8).padding(.top, 4) }
            // One line while empty, up to six as it is written in (: three empty lines took the timeline's room);
            // attach before, ⌄ to put the keyboard away while writing, then send (or ■ while it works).
            HStack(alignment: .bottom, spacing: 6) {
                attach
                Menu(L.undo.title) {
                    if let options = model.detail?.undo {
                        Button {
                            guard var offer = options.step else { return }
                            offer.mode = "step"
                            if offer.tools.isEmpty && (offer.autoWakeups ?? 0) == 0 { undoRound(offer) } else { undoConfirm = offer }
                        } label: { Text(L.undo.step); Text(options.step?.supported == true ? L.undo.stepHint : L.undo.reason(options.step?.reason)) }
                        .disabled(options.step?.supported != true)
                        Button {
                            var offer = options.turnOffer
                            offer.mode = "turn"
                            if offer.tools.isEmpty && (offer.autoWakeups ?? 0) == 0 { undoRound(offer) } else { undoConfirm = offer }
                        } label: { Text(L.undo.turn); Text(options.turnOffer.supported ? L.undo.turnHint : L.undo.reason(options.turnOffer.reason)) }
                        .disabled(!options.turnOffer.supported)
                    }
                }
                .font(.geist(13)).foregroundStyle(Palette.ink2).hitArea(width: 44, height: 44)
                .disabled(undoDisabled)
                .overlay {
                    if undoDisabled {
                        Color.clear.contentShape(Rectangle())
                            .onLongPressGesture { showUndoReason = true }
                            .accessibilityLabel(L.undo.title)
                            .accessibilityHint(undoReason)
                            .accessibilityAddTraits(.isButton)
                            .accessibilityAction { showUndoReason = true }
                    }
                }
                .help(undoDisabled ? undoReason : L.undo.title)
                .accessibilityHint(undoDisabled ? undoReason : L.undo.title)
                .alert(L.undo.title, isPresented: $showUndoReason) {} message: { Text(undoReason) }
                .confirmationDialog(L.undo.warning, isPresented: Binding(get: { undoConfirm != nil }, set: { if !$0 { undoConfirm = nil } }), titleVisibility: .visible) {
                    if let offer = undoConfirm {
                        Button(L.undo.title) { undoRound(offer) }
                    }
                    Button(L.common.cancel, role: .cancel) { undoConfirm = nil }
                } message: { Text(verbatim: (undoConfirm?.tools.joined(separator: ", ") ?? "") + ((undoConfirm?.autoWakeups ?? 0) > 0 ? "\n" + L.undo.wakeups(undoConfirm?.autoWakeups ?? 0) : "")) }
                TaskTextField(held: held, focused: $focused, disabled: model.detail == nil)
                if focused {
                    Button { focused = false } label: {
                        Image(systemName: "keyboard.chevron.compact.down").font(.geist(15)).foregroundStyle(Palette.ink2)
                            .frame(width: 36, height: 36)
                    }
                    .buttonStyle(PressStyle())
                    .accessibilityLabel(L.task.hideKeyboard)
                }
                if reading {
                    // Folded while reading back: the box is one line, and the key takes you to the latest.
                    if working { Spinner().accessibilityLabel(L.home.working).frame(height: 36) }
                    roundKey("arrow.down", label: L.chat.toLatest, enabled: true) { jumpTick += 1 }
                } else {
                    actions
                }
            }
            // Where it runs, on what, and whether it may hand work out (the Mac's seat line), out of the way while writing.
            if let task, !focused, !reading {
                HStack(spacing: 10) {
                    if let dir = task.dir, !dir.isEmpty {
                        Label { Text(verbatim: dir).font(.geistMono(9.5)) } icon: { Image(systemName: "folder").font(.geist(8.5)) }
                            .labelStyle(TightLabel())
                            .foregroundStyle(Palette.ink3)
                    }
                    TaskModelMenu(task: task, chat: chat, model: model)
                    if let locked = task.locked {
                        Label(L.task.locked, systemImage: "lock")
                            .font(.geist(9.5)).foregroundStyle(Palette.ink2)
                            .accessibilityLabel(L.task.lockedMakers(locked.makers.joined(separator: "+")))
                    }
                    if let dispatch = dispatchWord {
                        Text(verbatim: dispatch).font(.geist(9.5)).foregroundStyle(Palette.ink3)
                    }
                }
                .lineLimit(1)
                .truncationMode(.tail)
                .padding(.leading, 8).padding(.bottom, 2)
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
                .onTapGesture(perform: focusBox)
            }
        }
        .padding(.leading, 6).padding(.trailing, 6).padding(.vertical, 6)
        // A tap anywhere in the box that is not a key writes in it, not just on the text line. Behind the
        // views, not around them, so the field keeps its own taps and the keys stay keys.
        .background(RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous).fill(Palette.card).onTapGesture(perform: focusBox))
        .overlay(RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous).strokeBorder(focused ? Palette.accentLine : Palette.buttonLine, lineWidth: 1))
    }

    private func focusBox() { if model.detail != nil { focused = true } }

    /// Words sent in one tap from an empty box while the task waits, as the Mac's: Continue, How's it going?, and
    /// Do as suggested once it has reported. A row of their own over the box, each whole, scrolling sideways if
    /// they do not fit (: squeezed into the box they were cut to "Contin…").
    @ViewBuilder private var quickReplies: some View {
        if !working, empty, editing == nil, !focused, let detail = model.detail {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    ForEach(TaskTurns.quickAsks, id: \.label) { ask in chip(ask.label, sends: ask.text) { send(ask.text) } }
                    if TaskTurns.offersSuggestion(detail, queued: queue.items.count) {
                        chip(L.task.doSuggested, sends: TaskTurns.suggestReply) { send(TaskTurns.suggestReply) }
                    }
                }
                .padding(.horizontal, 2)
            }
            .scrollClipDisabled()
        }
    }

    private func chip(_ label: String, sends words: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(verbatim: label).font(.geist(12.5, .medium)).foregroundStyle(Palette.ink)
                .lineLimit(1).fixedSize()
                .padding(.horizontal, 11).frame(minHeight: 28)
                .background(Palette.card, in: RoundedRectangle(cornerRadius: Metrics.controlRadius, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: Metrics.controlRadius, style: .continuous).strokeBorder(Palette.buttonLine, lineWidth: 1))
                .hitArea(width: 60, height: 28)
        }
        .buttonStyle(PressStyle())
        .disabled(model.busy)
        .accessibilityHint(L.task.sends(words))
    }

    private var attach: some View {
        PhotoPickButton(limit: max(1, ImagePrep.maxCount - images.images.count), onPick: { loaders in loaders.forEach { images.add($0) } }) {
            Image(systemName: "paperclip").font(.geist(17)).foregroundStyle(Palette.ink2).frame(width: 36, height: 36)
                .hitArea(width: 36, height: 36)
        }
        .disabled(images.images.count >= ImagePrep.maxCount)
        .accessibilityLabel(L.picture.attach)
    }

    /// ■ in the empty box while a turn runs (it only interrupts), Queue once written in, else the round send key.
    @ViewBuilder private var actions: some View {
        if working && editing == nil {
            Spinner().accessibilityLabel(L.home.working)
            if empty {
                roundKey("stop.fill", label: L.task.interruptTurn, enabled: !model.busy) { Task { _ = await model.interrupt() } }
            } else {
                Button(L.task.queue) { sendDraft() }
                    .font(.geist(14, .semibold)).foregroundStyle(Palette.onAccent)
                    .padding(.horizontal, 14).frame(minHeight: 36)
                    .background(Palette.accent, in: RoundedRectangle(cornerRadius: Metrics.controlRadius, style: .continuous))
                    .buttonStyle(PressStyle())
                    .disabled(model.busy || images.preparing)
                    .hitArea(width: 60, height: 36)
            }
        } else if model.busy {
            ProgressView().tint(Palette.accentInk).frame(width: 36, height: 36)
        } else {
            roundKey("arrow.up", label: L.chat.send, enabled: !empty && !images.preparing) { sendDraft() }
        }
    }

    private func roundKey(_ icon: String, label: String, enabled: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: icon).font(.geist(icon == "stop.fill" ? 13 : 16, .semibold))
                .foregroundStyle(enabled ? Palette.onAccent : Palette.ink3)
                .frame(width: 36, height: 36)
                .background(Circle().fill(enabled ? Palette.accent : Palette.card2))
                .overlay(Circle().strokeBorder(enabled ? Palette.accentLine : Palette.line, lineWidth: 1))
                .hitArea(width: 36, height: 36)
        }
        .buttonStyle(PressStyle())
        .disabled(!enabled)
        .accessibilityLabel(label)
    }

    /// 禁止派单 / 允许派单 beside the model in the box's small line (the Mac's seat line under its box); nil until known.
    private var dispatchWord: String? {
        chat.seats.dispatch.map { $0.off ? L.task.dispatchDenied : L.task.dispatchAllowed }
    }

    // MARK: Actions

    private func sendDraft() {
        guard let attempt = model.sendFromDraft(held) else { return }
        Task { if await attempt.value { await didSend() } }
    }

    private func send(_ text: String) {
        Task { if await model.send(text) { editing = nil; await didSend() } }
    }

    private func didSend() async {
        note = nil
        sentTick += 1
        await chat.refreshTasks()
    }

    /// ■ and the owner's last words back in the box; they stay in the timeline as said.
    private func edit(_ entry: TaskTimelineEntry) async {
        guard empty else { note = DeferredText(L.task.clearBoxFirst); return }
        if task?.status == "running" { guard await model.interrupt() else { return } }
        note = nil
        draft = entry.text
        replying = entry.reply
        editing = entry.at
        focused = true
    }

    private func takeHandoff() {
        let id = model.id
        guard case let .task(_, reply)? = chat.takeHandoff({ if case let .task(task, _) = $0 { task == id } else { false } }) else { return }
        replying = reply
        focused = true
    }

    private func editQueued(_ item: QueueItem) async {
        guard empty else { note = DeferredText(L.task.clearBoxFirst); return }
        if let back = await model.withdraw(item) {
            note = nil
            draft = back.text
            // Its images come back too, as on the Mac.
            back.attachments.forEach { images.add(model.imageLoader($0)) }
            focused = true
        }
    }
}

/// Icon and title close together, for the small facts under the box.
private struct TightLabel: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 4) { configuration.icon; configuration.title }
    }
}

/// The task box's words, a view of its own so a key redraws only it, not the page and its timeline.
private struct TaskTextField: View {
    @Bindable var held: TaskDraft
    var focused: FocusState<Bool>.Binding
    let disabled: Bool

    var body: some View {
        TextField(L.task.messageTask, text: $held.text, axis: .vertical)
            .font(.geist(Metrics.bodySize)).foregroundStyle(Palette.ink)
            .lineLimit(1...6)
            .focused(focused)
            .disabled(disabled)
            .padding(.vertical, 7)
    }
}
