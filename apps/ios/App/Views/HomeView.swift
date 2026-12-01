import SwiftUI

/// The Mac's left column as a phone page: what needs the owner and the new reports first,
/// then the main chat, the open tasks by folder and the closed ones. A row pushes its page.
struct HomeView: View {
    let chat: ChatModel
    @Binding var path: [HomeRoute]
    @Environment(\.scenePhase) private var scenePhase
    @State private var finding = false
    /// Bumped each time Home comes back into view, to build its groups afresh.
    @State private var shown = 0
    let apps: AppsModel
    /// Home is the tab on screen: the tabs stay alive under one another, so coming back to Home from another tab is
    /// no `onAppear`.
    var visible = true
    /// The order of Running, Done and Closed (`TaskSort`).
    @AppStorage(TaskSort.storageKey) private var sortKey = TaskSort.recent.rawValue

    var body: some View {
        let lists = HomeLists.make(tasks: chat.taskSnapshot, pending: chat.pendingItems, sort: TaskSort(rawValue: sortKey) ?? .recent)
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                if !lists.needs.isEmpty {
                    HomeHeading(icon: "tray", title: L.home.needsYouStatus, count: lists.needs.count)
                    NavGroup(tint: Palette.accentSoft) {
                        ForEach(lists.needs) { need in
                            Button { open(need) } label: {
                                HomeRow(icon: need.rowSymbol,
                                        number: need.task, title: need.title, detail: needDetail(need),
                                        time: nil, pill: need.rowPill,
                                        tag: chat.taskSnapshot.first(where: { $0.id == need.task })?.rowTag,
                                        spinning: need.rowSpinning, iconTint: need.rowPill == nil ? nil : need.failed ? Palette.danger : Palette.accentInk, place: need.place,
                                        plan: chat.taskSnapshot.first(where: { $0.id == need.task })?.plan,
                                        pillTone: need.failed ? .danger : .filled, dot: need.unread,
                                        children: chat.taskSnapshot.first(where: { $0.id == need.task })?.childCounts.map(TaskBoardCounts.init))
                            }.buttonStyle(RowButtonStyle())
                        }
                    }
                }
                // Finished reports not opened yet: under 需要你, quiet, out of its count.
                if !lists.reports.isEmpty {
                    HomeHeading(icon: "book.closed", title: L.home.newReports, count: lists.reports.count)
                    NavGroup {
                        ForEach(lists.reports, id: \.id) { task in
                            Button { path.append(.task(task.id)) } label: { TaskRow(task: task, pill: L.home.newReport) }
                                .buttonStyle(RowButtonStyle())
                        }
                    }
                }
                if let alert = chat.highlights.data.pending.live.first {
                    Button { path.append(.highlights) } label: {
                        Label(alert.title, systemImage: "exclamationmark.triangle.fill")
                            .foregroundStyle(Palette.danger)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(12)
                            .background(Palette.danger.opacity(0.1), in: RoundedRectangle(cornerRadius: 10))
                    }.buttonStyle(.plain)
                }
                // 要事 in place of the main chat, which moved to Settings' 完整记录.
                NavGroup {
                    Button { path.append(.highlights) } label: {
                        HomeRow(icon: "flag", title: L.home.highlights, detail: highlightsLine, time: nil, pill: nil, tag: nil,
                                strong: false, chevron: true)
                    }.buttonStyle(RowButtonStyle())
                }
                .padding(.top, lists.needs.isEmpty && lists.reports.isEmpty ? 10 : 18)
                // Running, then Done, then Later: the place says the state, as the Mac's left column.
                if lists.open.isEmpty && lists.later.isEmpty {
                    HomeHeading(icon: "list.bullet", title: L.home.tasks, count: 0)
                    NavGroup {
                        Text(chat.tasksTick == 0 ? L.common.loading : L.home.noTasks)
                            .font(.geist(15)).foregroundStyle(Palette.ink2)
                            .frame(maxWidth: .infinity, minHeight: 52, alignment: .leading).padding(.horizontal, 14)
                    }
                }
                // 进行中, 做完了, 稍后, 在等别的 as the server groups them; an older server has no 在等别的.
                let columns = chat.taskSnapshot.contains(where: \.hasColumn)
                taskGroup(L.home.runningStatus, icon: "circle.dotted", tasks: lists.running, sorts: true)
                // 做完了 above 稍后 above 在等别的.
                taskGroup(columns ? L.home.doneGroup : L.home.doneStatus, icon: "checkmark.circle", tasks: lists.done,
                          sorts: lists.running.isEmpty)
                taskGroup(L.home.later, icon: "bookmark", tasks: lists.later, sorts: lists.running.isEmpty && lists.done.isEmpty)
                taskGroup(L.home.waitingGroup, icon: "clock", tasks: lists.waiting, sorts: lists.running.isEmpty && lists.done.isEmpty && lists.later.isEmpty)
                if !lists.closed.isEmpty {
                    NavGroup {
                        Button { path.append(.closed) } label: {
                            HomeRow(icon: "checkmark", title: L.home.closedStatus, detail: L.home.closedDetail, time: nil, pill: nil, tag: nil,
                                    strong: false, chevron: true, count: lists.closed.count)
                        }.buttonStyle(RowButtonStyle())
                    }
                    .padding(.top, 14)
                }
                // Review, as the Mac's left column, without Search and Projects (「先放 To-do 和
                // Research 到手机」).
                if chat.review.ready {
                    HomeHeading(icon: "folder", title: L.home.reviewSection, count: chat.review.openCount)
                    NavGroup {
                        Button { path.append(.todos) } label: {
                            HomeRow(icon: "checkmark", title: L.home.todo, detail: L.home.openTodos(chat.review.openCount), time: nil, pill: nil, tag: nil,
                                    strong: false, chevron: true)
                        }.buttonStyle(RowButtonStyle())
                        // Only the pages this heya has (`pages`): a friend's heya has no Research or Toolkit.
                        if chat.review.hasResearch {
                            Button { path.append(.research) } label: {
                                HomeRow(icon: "book", title: L.home.research, detail: L.home.requestedReports, time: nil, pill: nil, tag: nil,
                                        strong: false, chevron: true)
                            }.buttonStyle(RowButtonStyle())
                        }
                        if chat.review.hasToolkit {
                            Button { path.append(.toolkit) } label: {
                                HomeRow(icon: "shippingbox", title: L.home.toolkit, detail: L.home.toolVersions, time: nil, pill: nil, tag: nil,
                                        strong: false, chevron: true)
                            }.buttonStyle(RowButtonStyle())
                        }
                    }
                }
                // Feature modules (docs/design/app.md「功能模块」): those built in that heya has a service for.
                let features = FeatureRegistry.appsGroup(apps.names)
                if !features.isEmpty {
                    HomeHeading(icon: "square.grid.2x2", title: L.home.apps, count: nil)
                    NavGroup {
                        ForEach(features) { feature in
                            Button { path.append(.feature(feature.name)) } label: {
                                HomeRow(icon: feature.icon, title: feature.title, detail: feature.detail, time: nil, pill: nil, tag: nil,
                                        strong: false, chevron: true)
                            }.buttonStyle(RowButtonStyle())
                        }
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 24)
            // Back from a task or a new one, a row's words now and then stayed below its card, over the next group,
            // and scrolling did not mend it, only quitting the app. Not reproduced; the lists
            // likely changed while Home was covered or out of sight. Coming back builds the groups anew.
            .id(shown)
        }
        // Back on Home the list is read again too: a stream that went quiet left an answered task in Needs you.
        .onAppear { shown += 1; Task { await chat.refreshTasks() } }
        .onChange(of: visible) { _, now in if now { shown += 1; Task { await chat.refreshTasks() } } }
        // The title and the line to the Mac stay put while the lists scroll under them (:
        // scrolled with the lists, "Heya" ran into the clock).
        .safeAreaInset(edge: .top, spacing: 0) {
            VStack(spacing: 8) {
                HStack(alignment: .center) {
                    Text("Heya").font(.geist(30, .semibold)).foregroundStyle(Palette.inkStrong)
                        .accessibilityAddTraits(.isHeader)
                    Spacer(minLength: 8)
                    ConnectionLine(chat: chat)
                }
                .padding(.horizontal, 4)
                if let issue = chat.connection.incompatibility {
                    Text(verbatim: issue.message)
                        .font(.geist(15))
                        .fixedSize(horizontal: false, vertical: true)
                        .foregroundStyle(Palette.inkStrong)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                // Search, as the Mac's ⌘K.
                FindField { finding = true }
            }
            .padding(.horizontal, 16).padding(.top, 6).padding(.bottom, 8)
            .background(Palette.ground)
        }
        .sheet(isPresented: $finding) { FindSheet(chat: chat, place: nil) { chat.openFind($0) } }
        .font(.geist(16))
        .foregroundStyle(Palette.ink)
        .background(Palette.ground.ignoresSafeArea())
        .toolbar(.hidden, for: .navigationBar)
        .refreshable { await reload() }
        .task(id: scenePhase == .active && chat.connection.incompatibility == nil) {
            guard scenePhase == .active, chat.connection.incompatibility == nil else { return }
            chat.refreshPending()
            await chat.refreshTasks()
            if chat.seats.seats.isEmpty { await chat.seats.load() }
            await chat.seats.loadStatus()
            await chat.review.loadTodos()
            await loadApps()
            await chat.highlights.load()
        }
    }

    private func loadApps() async { await apps.load() }

    private func open(_ need: HomeLists.Need) {
        if let task = need.task { path.append(.task(task)) } else { path.append(.highlights) }
    }

    /// A group of tasks under its heading: Running, Done  or Later; nothing when it has none. The first of
    /// them has the order's choice at its heading's end (`sorts`).
    @ViewBuilder
    private func taskGroup(_ title: String, icon: String, tasks: [TaskSummary], sorts: Bool) -> some View {
        if !tasks.isEmpty {
            HStack(alignment: .lastTextBaseline, spacing: 8) {
                HomeHeading(icon: icon, title: title, count: tasks.count)
                Spacer(minLength: 8)
                if sorts { TaskSortMenu(sortKey: $sortKey) }
            }
            NavGroup {
                ForEach(tasks, id: \.id) { task in
                    Button { path.append(.task(task.id)) } label: { TaskRow(task: task, pill: nil, grouped: true) }
                        .buttonStyle(RowButtonStyle())
                        .taskPinMenu(task, client: chat.client)
                }
            }
        }
    }

    /// Hide a redundant error status, keeping any detail the server supplied.
    private func needDetail(_ need: HomeLists.Need) -> String? {
        if need.failed, let task = chat.taskSnapshot.first(where: { $0.id == need.task }),
           (task.activity?.who?.id ?? task.id) == task.id,
           task.step?.summary == nil, task.stuck == nil { return nil }
        return need.detail
    }

    /// What the 要事 page holds; nothing before it is read or from an older heya.
    private var highlightsLine: String? {
        let model = chat.highlights
        guard model.phase == .ready else { return nil }
        let waiting = model.data.pending.live.count + model.data.pending.alerts.count + model.cards(chat).count
        var parts: [String] = []
        if !model.data.pending.live.isEmpty || !model.data.pending.alerts.isEmpty { parts.append(L.highlights.reminder) }
        if waiting > 0 { parts.append(L.home.pendingCount(waiting)) }
        if !model.data.digests.isEmpty { parts.append(L.home.digestCount(model.data.digests.count)) }
        return parts.isEmpty ? L.highlights.nothingPending : parts.joined(separator: " · ")
    }

    private func reload() async {
        if chat.connection.incompatibility != nil { chat.reconnect(); return }
        chat.refreshPending()
        await chat.refreshTasks()
        await chat.seats.load()
        await chat.seats.loadStatus()
        await chat.review.loadTodos()
        await loadApps()
        await chat.highlights.load()
    }
}

/// Pages pushed from the home page.
enum HomeRoute: Hashable {
    case task(Int)
    /// 要事.
    case highlights
    /// The main chat, as 完整记录.
    case chat
    case closed
    case todos
    case research
    case report(ResearchReport)
    case feature(String)
    case toolkit
}

extension HomeRoute {
    /// A child's page swapped for its parent's: the child's route becomes the parent's, or goes when the
    /// parent's page is right under it, so Back never shows the same page twice; nothing changes when the child is not
    /// in the path (a page that did not come by it).
    static func toParent(_ path: [HomeRoute], child: Int, parent: Int) -> [HomeRoute] {
        guard let at = path.lastIndex(of: .task(child)) else { return path }
        var path = path
        if at > 0, path[at - 1] == .task(parent) { path.remove(at: at) } else { path[at] = .task(parent) }
        return path
    }
}

/// "Online · <Mac name>", or how the connection stands.
struct ConnectionLine: View {
    let chat: ChatModel

    var body: some View {
        if chat.connection.incompatibility != nil {
            Label(L.api.needsUpdate, systemImage: "exclamationmark.circle")
                .font(.geist(15, .semibold))
                .foregroundStyle(Palette.inkStrong)
                .fixedSize(horizontal: false, vertical: true)
        } else {
            let state = state
            HStack(spacing: 6) {
                Circle().fill(state.color).frame(width: 7, height: 7).accessibilityHidden(true)
                Text(verbatim: state.text).font(.geist(13)).foregroundStyle(state.danger ? Palette.danger : Palette.ink2).lineLimit(1)
            }
        }
    }

    private var state: (text: String, color: Color, danger: Bool) {
        switch chat.connection {
        case .live:
            // The relay's made-up address says nothing: the account's name for the Mac.
            return (L.home.onlineMac(chat.macName), Palette.online, false)
        case .incompatible:
            return (L.api.needsUpdate, Palette.ink2, false)
        case .connecting, .idle:
            return (L.chat.connecting, Palette.ink3, false)
        case let .waiting(_, error):
            if error?.status == 401 { return (L.home.signatureRetry, Palette.danger, true) }
            return (L.home.reconnecting, Palette.amber, false)
        }
    }
}

/// A heading over a group: icon, title, count.
struct HomeHeading: View {
    let icon: String
    let title: String
    var count: Int?

    var body: some View {
        HStack(spacing: 7) {
            Image(systemName: icon).font(.geist(13)).foregroundStyle(Palette.ink2).accessibilityHidden(true)
            Text(verbatim: title).font(.geist(15, .semibold)).foregroundStyle(Palette.inkStrong)
            if let count { Text(verbatim: "\(count)").font(.geist(13)).foregroundStyle(Palette.ink2) }
        }
        .padding(.top, 20).padding(.bottom, 8).padding(.leading, 2)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }
}

/// The order of Running, Done and Closed, at the end of the first task group's heading: its name, quiet, and the two
/// orders in the system's menu with the one chosen checked.
struct TaskSortMenu: View {
    @Binding var sortKey: String

    var body: some View {
        let sort = TaskSort(rawValue: sortKey) ?? .recent
        Menu {
            Picker(L.home.sortBy, selection: $sortKey) {
                ForEach(TaskSort.allCases) { Text(verbatim: $0.title).tag($0.rawValue) }
            }
        } label: {
            HStack(spacing: 4) {
                Text(verbatim: sort.short).font(.geist(13))
                Image(systemName: "chevron.down").font(.geist(10)).accessibilityHidden(true)
            }
            .foregroundStyle(Palette.ink2)
            .padding(.trailing, 2)
            .hitArea(width: 60, height: 20)
        }
        .accessibilityLabel(L.home.sortTasks)
        .accessibilityValue(sort.title)
    }
}

/// White rounded group with a fine border and rules between rows, as the Mac's `navGroup`.
struct NavGroup<Content: View>: View {
    var tint: Color? = nil
    @ViewBuilder var content: Content

    var body: some View {
        ruled
            .background(Palette.card)
            .background(tint ?? .clear)
            .clipShape(RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous).strokeBorder(Palette.line, lineWidth: 1))
    }

    /// The rows with a fine rule between them. From iOS 18 through the public `Group(subviews:)`: the phone now and then
    /// drew rows over one another and a card cut short, as if the rows' sizes had
    /// changed without the group's layout following; the private variadic tree is kept only for iOS 17.
    @ViewBuilder private var ruled: some View {
        if #available(iOS 18, *) {
            Group(subviews: content) { rows in
                VStack(spacing: 0) {
                    ForEach(rows) { row in
                        if row.id != rows.first?.id { Rectangle().fill(Palette.line).frame(height: 1) }
                        row
                    }
                }
            }
        } else {
            _VariadicView.Tree(RuledLayout()) { content }
        }
    }
}

/// Puts a fine rule between the children (iOS 17).
private struct RuledLayout: _VariadicView_UnaryViewRoot {
    func body(children: _VariadicView.Children) -> some View {
        VStack(spacing: 0) {
            ForEach(children) { child in
                if child.id != children.first?.id { Rectangle().fill(Palette.line).frame(height: 1) }
                child
            }
        }
    }
}

/// A row: icon box, title (two lines), a line under it, a pill and tag, the time on the right.
struct HomeRow: View {
    let icon: String
    /// A task's number, small and bare under the icon box: it takes no room from the title (    /// 「不要占用别的空间」), and out of the card's rounded top corner, where it sat awkwardly. Faint ink3, as
    /// asked (「颜色更淡」), though ink3 is otherwise kept off text.
    var number: Int? = nil
    let title: String
    let detail: String?
    let time: Int64?
    let pill: String?
    let tag: String?
    var strong = true
    var chevron = false
    var count: Int? = nil
    var spinning = false
    /// The icon's color when it carries the state (waiting, failed, done); the plain ink otherwise.
    var iconTint: Color? = nil
    /// The line's color when it carries the state (a task gone quiet); the second ink otherwise.
    var detailTint: Color? = nil
    /// Where a task runs, the folder and the other Mac, small at the end of the row's last line, under the time. As a
    /// watermark in the row's bottom corner it read as a stray word
    ///; the line is there anyway, so it still takes no room.
    var place: TaskPlace? = nil
    var plan: TaskPlan? = nil
    var pillTone: Pill.Tone = .plain
    /// A report not read yet: a small dot before the title, not a group or a word.
    var dot = false
    /// A listed parent's subtasks: a bar of the four groups and 做完/总数 at the row's bottom; nil without any.
    var children: TaskBoardCounts? = nil

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            VStack(spacing: 5) {
                IconBox(icon: icon, spinning: spinning, tint: iconTint)
                if let number {
                    Text(verbatim: "#\(number)").font(.geistMono(9)).foregroundStyle(Palette.ink3).lineLimit(1)
                }
            }
            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    if dot {
                        Circle().fill(Palette.danger).frame(width: 7, height: 7).alignmentGuide(.firstTextBaseline) { $0[.bottom] - 0.5 }
                            .accessibilityLabel(L.home.unreadDot)
                    }
                    Text(verbatim: title).font(.geist(15.5, strong ? .semibold : .regular)).foregroundStyle(Palette.inkStrong)
                        .lineLimit(2).multilineTextAlignment(.leading)
                    if let count { Text(verbatim: "\(count)").font(.geist(13)).foregroundStyle(Palette.ink2) }
                    Spacer(minLength: 4)
                    if let time {
                        TimelineView(.periodic(from: .now, by: 60)) { context in
                            Text(verbatim: RelativeTime.short(time, now: context.date)).font(.geist(12.5)).foregroundStyle(Palette.ink2)
                        }
                    }
                }
                let pills = pill != nil || tag?.isEmpty == false
                if let detail, !detail.isEmpty {
                    HStack(alignment: .lastTextBaseline, spacing: 0) {
                        Text(verbatim: detail).font(.geist(13.5)).foregroundStyle(detailTint ?? Palette.ink2).lineLimit(2).multilineTextAlignment(.leading)
                        if !pills { placeLabel }
                    }
                }
                if pills {
                    HStack(alignment: .top, spacing: 6) {
                        FlowLayout(spacing: 6) {
                            if let pill {
                                Pill(text: pill, tone: pillTone)
                            }
                            HStack(spacing: 6) {
                                if let plan, plan.total > 0 {
                                    PlanBar(done: plan.done, total: plan.total).frame(width: 28).accessibilityHidden(true)
                                }
                                if let tag, !tag.isEmpty { Text(verbatim: tag).font(.geist(12)).foregroundStyle(Palette.ink2) }
                            }
                        }
                        placeLabel
                    }
                    .padding(.top, 2)
                } else if detail?.isEmpty != false {
                    HStack(spacing: 0) { placeLabel }
                }
                // A parent's row ends with its subtasks' groups and 做完/总数, under the words.
                if let children, children.total > 0 {
                    HStack(spacing: 8) {
                        BoardSegmentBar(counts: children, height: 3)
                        Text(verbatim: L.task.boardRowCount(children.done, children.total))
                            .font(.geist(11.5)).foregroundStyle(Palette.ink3).lineLimit(1).monospacedDigit()
                    }
                    .padding(.top, 2)
                }
            }
            if chevron {
                Image(systemName: "chevron.right").font(.geist(12, .semibold)).foregroundStyle(Palette.ink2)
                    .padding(.top, 4).accessibilityHidden(true)
            }
        }
        .padding(.horizontal, 14).padding(.vertical, 12)
        .frame(maxWidth: .infinity, minHeight: 52, alignment: .leading)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    /// The place, pushed to the line's end: it keeps its width and the line's words wrap before it. The folder a little
    /// clearer than the other Mac, which is smaller and fainter still before it (
    /// 「在哪台电脑只需要很小很小更淡的文字」).
    @ViewBuilder private var placeLabel: some View {
        if let place, place.dir != nil || place.machine != nil {
            Spacer(minLength: 8)
            HStack(alignment: .firstTextBaseline, spacing: 4) {
                if let machine = place.machine {
                    Text(verbatim: machine).font(.geistMono(8)).foregroundStyle(Palette.ink3.opacity(0.5))
                }
                if let dir = place.dir {
                    Text(verbatim: dir).font(.geistMono(10.5)).foregroundStyle(Palette.ink3)
                }
            }
            .lineLimit(1).truncationMode(.middle)
            .frame(maxWidth: 140, alignment: .trailing)
            .dynamicTypeSize(...DynamicTypeSize.xLarge)
            .layoutPriority(1)
        }
    }
}

/// A task's row: number and title, its state as a pill, the last step while it runs.
struct TaskRow: View {
    let task: TaskSummary
    let pill: String?
    /// In Running or Done: the group says the state, so the row keeps a word only for what asks something of
    /// the owner; one under way says its step instead, in danger with a clock once nothing new has happened for a while.
    var grouped = false

    var body: some View {
        if grouped && task.status == "running" {
            // The quiet time moves on by itself.
            TimelineView(.periodic(from: .now, by: 60)) { context in row(now: context.date) }
        } else {
            row(now: .now)
        }
    }

    private func row(now: Date) -> some View {
        let stale = grouped && (!task.hasColumn || task.column == "running") && task.stale(now: now)
        return HomeRow(icon: stale && task.rowIcon == nil ? "clock" : icon, number: task.id, title: task.title, detail: task.rowDetail(now: now, grouped: grouped),
                       time: task.rowAt, pill: rowPill, tag: task.rowTag,
                       spinning: working && (!stale || task.rowIcon != nil), iconTint: stale && task.rowIcon == nil ? Palette.danger : iconTint, detailTint: stale ? Palette.danger : nil,
                       place: task.place, plan: task.plan,
                       pillTone: pill != nil ? (task.hasColumn ? .plain : .accent) : Self.tone(task, grouped: grouped), dot: task.hasColumn && task.unread,
                       children: task.childCounts.map(TaskBoardCounts.init))
            // What waits on the owner stands out in the task list too.
            .background(pill == nil && task.allowsOwnerBadge && task.needsOwner ? Palette.accentSoft : .clear)
    }

    /// The word a grouped row keeps: only what asks something of the owner, and 「等目录」 as the Mac's.
    static func tone(_ task: TaskSummary, grouped: Bool = false) -> Pill.Tone {
        if grouped {
            if task.hasError { return .danger }
            if task.needsOwner { return .filled }
            if task.dirWait || task.hasColumn { return .plain }
            return task.unread ? .accent : .plain
        }
        if task.displayState == "error" { return .danger }
        if task.needsOwner { return .filled }
        if task.looksWorking { return .quiet }
        switch task.status {
        case "running", "closing", "stopping", "waiting", "blocked": return .quiet
        case "error", "failed": return .danger
        default: return .plain
        }
    }

    private var groupWord: String? {
        // With the server's column the group says the state; a word only for 需要你's reason, and the dot for unread.
        if task.hasColumn {
            if task.needsOwner { return task.youWord }
            return task.dirWait ? L.home.waitingFolder : nil
        }
        if task.hasError { return L.home.errorStatus }
        if task.needsOwner { return task.asks ? L.chat.question : L.home.needsYouStatus }
        if task.dirWait { return L.home.waitingFolder }
        if task.planUnfinished && !task.unread { return L.home.waitingStatus }
        return task.unread ? L.home.newReport : nil
    }

    var rowPill: String? {
        if let pill { return pill }
        if !task.allowsOwnerBadge { return task.dirWait ? L.home.waitingFolder : nil }
        return task.hasColumn || grouped ? groupWord : task.statusWord
    }

    var icon: String {
        if let symbol = task.rowSymbol { return symbol }
        if task.needsOwner { return "tray" }
        if task.hasError { return "exclamationmark.triangle" }
        if working { return "circle.dotted" }
        if task.status == "stopped" { return "minus" }
        if task.planUnfinished { return "clock" }
        return task.status == "idle" ? "checkmark.circle.fill" : "checkmark"
    }

    /// Each state its own shape and, for the three that matter, a color (
    /// 「已完成的只是个对勾区分度不够」): waiting on the owner in the accent, failed in danger, done as a filled check in
    /// the secondary ink, neither green nor black; running keeps the plain spinner and closed or stopped the plain ink.
    private var iconTint: Color? {
        if let icon = task.rowIcon {
            switch icon {
            case "hand": return Palette.accentInk
            case "check": return Palette.ink2
            default: return nil
            }
        }
        if task.needsOwner { return Palette.accentInk }
        if task.hasError { return Palette.danger }
        if working { return nil }
        return task.status == "idle" ? Palette.ink2 : nil
    }

    /// Shown as working, as the Mac's square: what Running lists (`underway`: running, closing, stopping, standing by
    /// with commands running, waiting for its directory), never a check that reads as done ( codex-sol 评审).
    private var working: Bool { task.rowIcon.map { $0 == "spinner" } ?? task.underway }
}

/// The system spinner drawn in SwiftUI. The UIKit one behind `ProgressView` lost its place when a row was laid out
/// again and sat in the box's top-left corner, so the row draws its own, always centered.
struct SpokeSpinner: View {
    var size: CGFloat = 18
    var color: Color = Palette.ink2
    private let spokes = 8

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 12)) { context in
            let step = Int(context.date.timeIntervalSinceReferenceDate * Double(spokes)) % spokes
            ZStack {
                ForEach(0..<spokes, id: \.self) { i in
                    Capsule()
                        .fill(color)
                        .frame(width: size * 0.12, height: size * 0.3)
                        .offset(y: -size * 0.33)
                        .rotationEffect(.degrees(Double(i) / Double(spokes) * 360))
                        .opacity(0.25 + 0.75 * Double((i - step + spokes) % spokes) / Double(spokes - 1))
                }
            }
            .frame(width: size, height: size)
        }
    }
}

/// The square behind a row's icon.
struct IconBox: View {
    let icon: String
    var spinning = false
    var tint: Color? = nil

    var body: some View {
        Group {
            if spinning { SpokeSpinner(size: 18, color: Palette.ink2) }
            else { Image(systemName: icon).font(.geist(tint == nil ? 14 : 16, tint == nil ? .regular : .semibold)).foregroundStyle(tint ?? Palette.ink2) }
        }
        .frame(width: 34, height: 34)
        .background(Palette.card2, in: RoundedRectangle(cornerRadius: Metrics.controlRadius, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Metrics.controlRadius, style: .continuous).strokeBorder(Palette.line, lineWidth: 1))
        .accessibilityHidden(true)
    }
}

/// A small word for a state. Only what asks something of the owner takes the accent: "Needs you" filled, a new
/// report outlined; a failure in danger; what is underway sits on a quiet gray ground without a border, and the
/// rest is a plain outline (: Running in the accent read like Needs you).
struct Pill: View {
    enum Tone: Equatable {
        case plain, quiet, accent, filled, danger
    }

    let text: String
    var tone: Tone

    init(text: String, tone: Tone) {
        self.text = text
        self.tone = tone
    }

    init(text: String, accent: Bool = false, filled: Bool = false) {
        self.init(text: text, tone: filled ? .filled : accent ? .accent : .plain)
    }

    var body: some View {
        Text(verbatim: text).font(.geist(12, tone == .filled ? .semibold : .medium))
            .foregroundStyle(ink)
            .padding(.horizontal, 6).padding(.vertical, 1.5)
            .background(ground, in: RoundedRectangle(cornerRadius: 5))
            .overlay(RoundedRectangle(cornerRadius: 5).strokeBorder(border, lineWidth: 1))
    }

    private var ink: Color {
        switch tone {
        case .filled: Palette.onAccent
        case .accent: Palette.accentInk
        case .danger: Palette.danger
        case .plain, .quiet: Palette.ink2
        }
    }

    private var ground: Color {
        switch tone {
        case .filled: Palette.accent
        case .accent: Palette.accentSoft
        case .quiet: Palette.card2
        case .plain, .danger: .clear
        }
    }

    private var border: Color {
        switch tone {
        case .filled, .accent: Palette.accentLine
        case .danger: Palette.danger.opacity(0.5)
        case .quiet: .clear
        case .plain: Palette.line
        }
    }
}

/// A row that darkens while pressed.
struct RowButtonStyle: ButtonStyle {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func makeBody(configuration: Configuration) -> some View {
        configuration.label.background(configuration.isPressed ? Palette.card2 : .clear)
            .animation(reduceMotion ? nil : .easeOut(duration: 0.1), value: configuration.isPressed)
    }
}

/// The closed tasks, in the order chosen on Home (`TaskSort`).
struct ClosedTasksView: View {
    let chat: ChatModel
    @Binding var path: [HomeRoute]
    @AppStorage(TaskSort.storageKey) private var sortKey = TaskSort.recent.rawValue

    var body: some View {
        let closed = HomeLists.make(tasks: chat.taskSnapshot, pending: [], sort: TaskSort(rawValue: sortKey) ?? .recent).closed
        ScrollView {
            NavGroup {
                ForEach(closed, id: \.id) { task in
                    Button { path.append(.task(task.id)) } label: { TaskRow(task: task, pill: nil) }
                        .buttonStyle(RowButtonStyle())
                        .taskPinMenu(task, client: chat.client)
                }
            }
            .padding(16)
        }
        .background(Palette.ground.ignoresSafeArea())
        .navigationTitle(L.home.closedStatus).navigationBarTitleDisplayMode(.inline)
    }
}
/// A seat letter in the same square box as the table and filters.
struct SeatLetter: View {
    let label: String
    var size: CGFloat = 34
    var selected = false

    var body: some View {
        Text(verbatim: SeatAvatar.letter(label))
            .font(.geistMono(size * 0.44, .medium))
            .foregroundStyle(selected ? Palette.onAccent : Palette.ink)
            .frame(width: size, height: size)
            .background(RoundedRectangle(cornerRadius: Metrics.controlRadius).fill(selected ? Palette.accent : Palette.card2))
            .overlay(RoundedRectangle(cornerRadius: Metrics.controlRadius).strokeBorder(selected ? Palette.accentLine : Palette.line, lineWidth: 1))
            .accessibilityHidden(true)
    }
}

