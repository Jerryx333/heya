import SwiftUI

/// A task's subtasks board, the task page's second page: the total bar and legend, then the four
/// fixed groups — 轮到你 / 在做 / 在等别的 / 做完了 — an empty group left out and 做完了 folded to one line until
/// opened. A card says what the child does now, how far its plan got, on which computer and how long it has been
/// quiet; it never says its seat. The cards a child waits on hang under its card, answered there. A card
/// opens the child's record from the bottom, as before. A child still has no page of its own.
struct TaskChildrenBoard: View {
    let task: Int
    let children: [TaskChild]
    /// The open cards of each listed child.
    var cards: [Int: [CardItem]] = [:]
    let chat: ChatModel
    /// 做完了 unfolds when a finished child was opened from elsewhere; the page keeps it.
    @Binding var doneOpen: Bool
    var scrollSample: (Double, Double, Double, Bool) -> Void = { _, _, _, _ in }
    /// A card opens the child's whole record from the bottom.
    let open: (TaskChild) -> Void

    private var counts: TaskBoardCounts { TaskBoardCounts(children: children) }

    var body: some View {
        TimelineView(.periodic(from: .now, by: 60)) { context in
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    VStack(alignment: .leading, spacing: 8) {
                        BoardSegmentBar(counts: counts)
                        BoardLegend(counts: counts)
                    }
                    ForEach(TaskBoard.lanes, id: \.self) { lane in
                        laneView(lane, now: context.date)
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 12)
                .padding(.bottom, 20)
                .background(TaskTopBarScroll(sample: scrollSample))
            }
        }
        .background(Palette.ground)
        .accessibilityElement(children: .contain)
    }

    /// A group with any children: its heading with the count, then a card per child. 做完了 is its own.
    @ViewBuilder private func laneView(_ lane: String, now: Date) -> some View {
        let inLane = children.filter { $0.boardLane == lane }
        if !inLane.isEmpty {
            if lane == "done" {
                doneLane(inLane, now: now)
            } else {
                VStack(alignment: .leading, spacing: 8) {
                    Text(verbatim: L.task.boardGroupCount(TaskBoard.groupName(lane), inLane.count))
                        .font(.geist(11.5, .semibold))
                        .foregroundStyle(lane == "you" ? Palette.accentInk : Palette.ink2)
                    ForEach(inLane) { child in childBlock(child, now: now) }
                }
            }
        }
    }

    /// 做完了, folded to one line until the owner opens it.
    private func doneLane(_ inLane: [TaskChild], now: Date) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Button { doneOpen.toggle() } label: {
                HStack(spacing: 6) {
                    Text(verbatim: L.task.boardGroupCount(TaskBoard.groupName("done"), inLane.count))
                        .font(.geist(11.5, .semibold)).foregroundStyle(Palette.ink2)
                    Spacer(minLength: 0)
                    Image(systemName: doneOpen ? "chevron.down" : "chevron.right")
                        .font(.geist(11)).foregroundStyle(Palette.ink2).accessibilityHidden(true)
                }
                .frame(minHeight: 28)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityHint(doneOpen ? L.task.boardCollapse : L.task.boardExpand)
            if doneOpen {
                ForEach(inLane) { child in childBlock(child, now: now) }
            }
        }
    }

    /// A child's card, and the cards it waits on right under it.
    private func childBlock(_ child: TaskChild, now: Date) -> some View {
        VStack(spacing: 8) {
            Button { open(child) } label: { card(child, now: now) }
                .buttonStyle(.plain)
                .accessibilityHint(L.task.childRecord)
            if let waiting = cards[child.id], !waiting.isEmpty {
                VStack(spacing: 8) {
                    ForEach(waiting) { item in CardView(card: item, chat: chat, inSheet: true, showsSource: false) }
                }
            }
        }
    }

    private func card(_ child: TaskChild, now: Date) -> some View {
        let lane = child.boardLane
        let quiet = child.boardQuiet(now: now)
        let dispatches = TaskDispatchActivity.running(chat.seats.dispatches, task: child.id)
        return VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(verbatim: "#\(child.id)").font(.geist(14)).foregroundStyle(Palette.ink2).lineLimit(1).fixedSize()
                Text(verbatim: child.title).font(.geist(14, .semibold)).foregroundStyle(Palette.ink).lineLimit(1)
                Spacer(minLength: 8)
                Text(verbatim: child.boardWord)
                    .font(.geist(12, lane == "you" ? .semibold : .regular))
                    .foregroundStyle(lane == "you" ? Palette.accentInk : Palette.ink2).lineLimit(1)
            }
            if let why = child.why, !why.isEmpty {
                Text(verbatim: why).font(.geist(12.5)).foregroundStyle(Palette.ink2).lineLimit(2)
            } else if let step = child.step, !step.isEmpty {
                Text(verbatim: L.task.boardDoing(step)).font(.geist(12.5)).foregroundStyle(Palette.ink2).lineLimit(1)
            }
            ForEach(dispatches.prefix(TaskDispatchActivity.cardLimit)) { dispatch in
                let line = TaskDispatchActivity.seatRow(dispatch, seat: chat.seats.seat(named: dispatch.seat),
                                                        alongside: child.step?.isEmpty == false, now: now)
                Text(verbatim: line.text).font(.geist(12.5))
                    .foregroundStyle(line.quiet ? Palette.ink2 : Palette.ink).lineLimit(1)
            }
            if dispatches.count > TaskDispatchActivity.cardLimit {
                Text(verbatim: L.dispatchActivity.moreSeats(dispatches.count - TaskDispatchActivity.cardLimit))
                    .font(.geist(12.5)).foregroundStyle(Palette.ink2)
            }
            // An errored child says why on its second line, as its opened row does on the Mac.
            if let stuck = child.stuck, !stuck.isEmpty {
                Text(verbatim: stuck).font(.geist(12.5)).foregroundStyle(Palette.ink2).lineLimit(2)
            }
            HStack(spacing: 6) {
                if let plan = child.plan, plan.total > 0 {
                    BoardPlanBar(done: plan.done, total: plan.total, accent: lane == "you")
                    Text(verbatim: "\(plan.done)/\(plan.total)").font(.geist(11)).foregroundStyle(Palette.ink3)
                        .monospacedDigit().lineLimit(1)
                }
                if let machine = child.machine, !machine.isEmpty {
                    Text(verbatim: machine).font(.geist(11)).foregroundStyle(Palette.ink3).lineLimit(1)
                }
                if let running = child.boardBackground(now: now) {
                    Spacer(minLength: 4)
                    Text(verbatim: running).font(.geist(11)).foregroundStyle(Palette.ink3).lineLimit(1)
                } else if let quiet {
                    Spacer(minLength: 4)
                    if quiet.stuck {
                        Image(systemName: "clock").font(.geist(10, .semibold)).foregroundStyle(Palette.accentInk)
                            .accessibilityHidden(true)
                    }
                    Text(verbatim: quiet.text)
                        .font(.geist(11, quiet.stuck ? .semibold : .regular))
                        .foregroundStyle(quiet.stuck ? Palette.accentInk : Palette.ink3)
                        .lineLimit(1)
                }
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.card, in: RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous)
            .strokeBorder(lane == "you" ? Palette.accentLine : Palette.line, lineWidth: 1))
        .contentShape(RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous))
        .accessibilityElement(children: .combine)
    }
}

/// The task page's segment under the title: 对话 or 子任务 N, with how many wait on the owner in the accent.
struct TaskBoardTabs: View {
    @Binding var selected: Bool
    let counts: TaskBoardCounts

    var body: some View {
        HStack(spacing: 2) {
            tab(L.task.boardChat, on: !selected) { selected = false }
            tab(L.task.boardTab(counts.total), on: selected, waiting: counts.you) { selected = true }
        }
        .padding(2)
        .background(Palette.card2, in: RoundedRectangle(cornerRadius: Metrics.controlRadius, style: .continuous))
    }

    private func tab(_ text: String, on: Bool, waiting: Int = 0, tap: @escaping () -> Void) -> some View {
        Button(action: tap) {
            HStack(spacing: 4) {
                Text(verbatim: text).lineLimit(1)
                if waiting > 0 {
                    Text(verbatim: L.task.boardTabWaiting(waiting)).foregroundStyle(Palette.accentInk).lineLimit(1)
                }
            }
            .font(.geist(13.5, on ? .semibold : .regular))
            .foregroundStyle(Palette.ink)
            .frame(maxWidth: .infinity, minHeight: 32)
            .background(on ? Palette.card : .clear,
                        in: RoundedRectangle(cornerRadius: Metrics.controlRadius, style: .continuous))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .hitArea(width: 120, height: 32)
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}

/// The board's total bar: done, running, 轮到你 and 在等别的, each as wide as its share; an empty group leaves no
/// segment. The waiting group is an outline, running a lighter ink.
struct BoardSegmentBar: View {
    let counts: TaskBoardCounts
    var height: CGFloat = 6

    private struct Segment {
        let lane: String
        let color: Color?
        let outline: Bool
        let count: Int
    }

    private var segments: [Segment] {
        TaskBoard.legendLanes.compactMap { lane in
            let count = counts.count(lane)
            guard count > 0 else { return nil }
            switch lane {
            case "done": return Segment(lane: lane, color: Palette.ink3, outline: false, count: count)
            case "running": return Segment(lane: lane, color: Palette.ink3.opacity(0.45), outline: false, count: count)
            case "you": return Segment(lane: lane, color: Palette.accent, outline: false, count: count)
            default: return Segment(lane: lane, color: nil, outline: true, count: count)
            }
        }
    }

    var body: some View {
        GeometryReader { geometry in
            let gaps = CGFloat(max(0, segments.count - 1)) * 2
            let room = max(0, geometry.size.width - gaps)
            HStack(spacing: 2) {
                ForEach(Array(segments.enumerated()), id: \.offset) { _, segment in
                    segmentView(segment)
                        .frame(width: room * CGFloat(segment.count) / CGFloat(max(1, counts.total)), height: height)
                }
            }
        }
        .frame(height: height)
        .accessibilityHidden(true)
    }

    @ViewBuilder private func segmentView(_ segment: Segment) -> some View {
        let shape = RoundedRectangle(cornerRadius: height / 2, style: .continuous)
        if segment.outline {
            shape.strokeBorder(Palette.buttonLine, lineWidth: 1)
        } else {
            shape.fill(segment.color ?? Palette.ink3)
        }
    }
}

/// The groups the total bar has, with their counts; an empty group is left out, as its segment is.
struct BoardLegend: View {
    let counts: TaskBoardCounts

    var body: some View {
        FlowLayout(spacing: 10) {
            ForEach(TaskBoard.legendLanes.filter { counts.count($0) > 0 }, id: \.self) { lane in
                HStack(spacing: 4) {
                    BoardLegendSwatch(lane: lane)
                    Text(verbatim: L.task.boardLegend(TaskBoard.legendName(lane), counts.count(lane)))
                        .font(.geist(11)).foregroundStyle(Palette.ink3).lineLimit(1)
                }
            }
        }
    }
}

private struct BoardLegendSwatch: View {
    let lane: String

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 2, style: .continuous)
        Group {
            switch lane {
            case "done": shape.fill(Palette.ink3)
            case "running": shape.fill(Palette.ink3.opacity(0.45))
            case "you": shape.fill(Palette.accent)
            default: shape.strokeBorder(Palette.ink3, lineWidth: 1)
            }
        }
        .frame(width: 8, height: 8)
        .accessibilityHidden(true)
    }
}

/// A card's quiet progress: 56 wide, 4 high, what is done in the ink (the accent for a child in 轮到你).
struct BoardPlanBar: View {
    let done: Int
    let total: Int
    var accent = false

    var body: some View {
        let fraction = total > 0 ? CGFloat(max(0, min(done, total))) / CGFloat(total) : 0
        GeometryReader { geometry in
            ZStack(alignment: .leading) {
                Capsule().fill(Palette.card2)
                Capsule().fill(accent ? Palette.accent : Palette.ink3).frame(width: geometry.size.width * fraction)
            }
            .overlay(Capsule().strokeBorder(Palette.line, lineWidth: 1))
        }
        .frame(width: 56, height: 4)
        .accessibilityHidden(true)
    }
}

/// The one line over the box on the conversation page: how many children, the groups that have any, and how
/// many cards wait on the owner. A tap turns to the board.
struct TaskChildrenFoldBar: View {
    let counts: TaskBoardCounts
    let waiting: Int
    let open: () -> Void

    var body: some View {
        Button(action: open) {
            HStack(spacing: 8) {
                Image(systemName: "chevron.right").font(.geist(11)).foregroundStyle(Palette.ink2)
                    .frame(width: 14).accessibilityHidden(true)
                Text(verbatim: L.task.childrenFoldTitle(counts.total))
                    .font(.geist(12.5, .semibold)).foregroundStyle(Palette.ink2).lineLimit(1)
                let parts = TaskBoard.foldedParts(counts).joined(separator: " · ")
                if !parts.isEmpty {
                    Text(verbatim: parts).font(.geist(12)).foregroundStyle(Palette.ink3).lineLimit(1)
                }
                Spacer(minLength: 4)
                if waiting > 0 {
                    Text(verbatim: L.task.boardWaitingCards(waiting))
                        .font(.geist(12.5, .semibold)).foregroundStyle(Palette.accent).lineLimit(1)
                }
            }
            .padding(.horizontal, 10).padding(.vertical, 7)
            .background(waiting > 0 ? Palette.accentSoft : Palette.card2,
                        in: RoundedRectangle(cornerRadius: Metrics.controlRadius, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: Metrics.controlRadius, style: .continuous)
                .strokeBorder(waiting > 0 ? Palette.accentLine : .clear, lineWidth: 1))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityHint(L.task.boardOpen)
    }
}

/// The two pages' small dots, as the design has them; they move nothing and take no gestures.
struct BoardPageDots: View {
    let index: Int

    var body: some View {
        HStack(spacing: 6) {
            ForEach(0..<2, id: \.self) { i in
                Circle().fill(i == index ? Palette.ink2 : Palette.line).frame(width: 6, height: 6)
            }
        }
        .accessibilityHidden(true)
    }
}

/// A child's whole conversation over its parent's page, the task page itself in a sheet: the same timeline,
/// and its own box, so the owner speaks to the child there (heya tells the parent what was
/// said). Not a page of its own: nothing in the path, no way to close or search the child from here.
struct ChildRecordSheet: View {
    let child: TaskChild
    let chat: ChatModel
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .top, spacing: 10) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(L.task.childRecordTitle("#\(child.id) \(child.title)")).font(.geist(15, .semibold)).foregroundStyle(Palette.ink)
                        .fixedSize(horizontal: false, vertical: true)
                    Text(verbatim: "\(child.state) · \(L.task.childRecordOnly)").font(.geist(12.5)).foregroundStyle(Palette.ink2)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 8)
                Button(L.common.close) { dismiss() }.font(.geist(15)).foregroundStyle(Palette.ink)
            }
            .padding(.horizontal, 18).padding(.top, 18).padding(.bottom, 12)
            TimelineView(.periodic(from: .now, by: 15)) { context in
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(TaskDispatchActivity.running(chat.seats.dispatches, task: child.id)) { dispatch in
                        ChildDispatchActivityRow(dispatch: dispatch, seat: chat.seats.seat(named: dispatch.seat), now: context.date)
                    }
                }
                .padding(.horizontal, 18)
            }
            TaskDetailView(chat: chat, id: child.id, path: .constant([]), embedded: true)
        }
        .background(Palette.ground)
    }
}


private struct ChildDispatchActivityRow: View {
    let dispatch: SeatDispatch
    let seat: Seat?
    let now: Date
    @State private var activityOpen = false

    var body: some View {
        let line = TaskDispatchActivity.seatRow(dispatch, seat: seat, now: now)
        VStack(alignment: .leading, spacing: 6) {
            Button { activityOpen.toggle() } label: {
                Text(verbatim: line.text).font(.geist(12.5))
                    .foregroundStyle(line.quiet ? Palette.ink2 : Palette.ink)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityValue(activityOpen ? L.task.boardCollapse : L.task.boardExpand)
            if activityOpen {
                let steps = TaskDispatchActivity.steps(dispatch, now: now)
                if !steps.isEmpty {
                    Text(verbatim: L.dispatchActivity.steps).font(.geist(12, .semibold)).foregroundStyle(Palette.ink2)
                    ForEach(Array(steps.enumerated()), id: \.offset) { _, step in
                        Text(verbatim: step).font(.geist(12)).foregroundStyle(Palette.ink2)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
        }
    }
}
