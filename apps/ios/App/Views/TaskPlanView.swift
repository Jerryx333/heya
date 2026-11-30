import SwiftUI

/// The top of a task page (, 计划清单): the acceptance steps the task reported when it
/// started, the done ones checked and faint, under a count and a thin bar, as GitHub's task lists and Linear's
/// sub-issues show progress, with no colour of its own (no green); then what runs once the task is done. Nothing for a
/// task with neither.
struct TaskPlanView: View {
    let task: TaskSummary
    /// The rounds reported before this plan, folded to one line until opened.
    @State private var earlierOpen = false

    var body: some View {
        if let plan = task.plan, !plan.steps.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 8) {
                    Text(L.task.plan).font(.geist(12.5, .semibold)).foregroundStyle(Palette.ink2)
                    Text(verbatim: plan.fraction).font(.geistMono(12.5)).foregroundStyle(Palette.ink2)
                    PlanBar(done: plan.done, total: plan.total)
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(L.task.planProgress(plan.done, plan.total))
                PlanSteps(steps: plan.steps, faint: false, moving: task.moving)
                if !plan.earlier.isEmpty {
                    Button {
                        earlierOpen.toggle()
                    } label: {
                        HStack(spacing: 4) {
                            Text(verbatim: L.task.planEarlier(plan.earlier.count))
                            Image(systemName: earlierOpen ? "chevron.down" : "chevron.right").font(.geist(10))
                        }
                        .font(.geist(12.5)).foregroundStyle(Palette.ink2)
                        .frame(minHeight: 32)
                    }
                    .buttonStyle(.plain)
                    if earlierOpen {
                        ForEach(Array(plan.earlier.enumerated().reversed()), id: \.offset) { index, round in
                            VStack(alignment: .leading, spacing: 6) {
                                Text(verbatim: L.task.planRound(index + 1, round.done, round.total))
                                    .font(.geist(12.5, .semibold)).foregroundStyle(Palette.ink2)
                                PlanSteps(steps: round.steps, faint: true)
                            }
                        }
                    }
                }
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Palette.card2, in: RoundedRectangle(cornerRadius: Metrics.controlRadius, style: .continuous))
        }
        ForEach(task.then, id: \.id) { then in
            Text(verbatim: L.task.thenTask(then.id, then.title))
                .font(.geist(12.5)).foregroundStyle(Palette.ink2).lineLimit(2)
        }
    }
}

func planCompletionBurstStep(previous: [TaskPlan.PlanStep]?, current: [TaskPlan.PlanStep], faint: Bool) -> Int? {
    guard !faint, let previous,
          previous.contains(where: { !$0.done && !$0.dropped }),
          current.allSatisfy({ $0.done || $0.dropped }) else { return nil }
    let completed = current.indices.filter { index in
        guard previous.indices.contains(index) else { return false }
        let before = previous[index]
        let after = current[index]
        return before.text == after.text && !before.done && !before.dropped && after.done && !after.dropped
    }
    // A batched update with multiple new checkmarks does not tell us which step finished last.
    return completed.count == 1 ? completed.first : nil
}

/// A plan's steps: done ones checked and faint, called-off ones faint and marked; faint draws a whole
/// earlier round in the second ink. While the task moves, the first unticked step is marked 进行中 by a shape of its
/// own, never green.
struct PlanSteps: View {
    let steps: [TaskPlan.PlanStep]
    let faint: Bool
    var moving = false
    @State private var acceptanceDetail: String?
    @State private var burstStep: Int?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var completionSteps: [TaskPlan.PlanStep] {
        steps.map { .init(text: $0.text, done: $0.done, dropped: $0.dropped) }
    }

    /// The step being worked on now: the first unticked one while the task moves, nil otherwise.
    private var current: Int? {
        guard moving, !faint else { return nil }
        return steps.firstIndex { !$0.done && !$0.dropped }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            ForEach(Array(steps.enumerated()), id: \.offset) { index, step in
                CompletionFeedback(done: step.checked) { scale, stroke, drawing in
                    VStack(alignment: .leading, spacing: 4) {
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            ZStack {
                                Image(systemName: index == current ? "circle.lefthalf.filled" : step.done ? "checkmark.square.fill" : "square")
                                    .opacity(step.checked && drawing ? 0 : 1)
                                if step.checked && drawing {
                                    RoundedRectangle(cornerRadius: 2).fill(Palette.ink2)
                                        .frame(width: 12, height: 12)
                                    CompletionCheck().trim(from: 0, to: stroke)
                                        .stroke(Palette.card2, style: StrokeStyle(lineWidth: 1.4, lineCap: .round, lineJoin: .round))
                                        .frame(width: 9, height: 9)
                                }
                            }
                            .font(.geist(14)).foregroundStyle(Palette.ink2)
                            .scaleEffect(step.done ? scale : 1)
                            .overlay {
                                if !faint && !reduceMotion && drawing && burstStep == index {
                                    PlanCompletionBurst(progress: stroke)
                                        .fill(Palette.ink2)
                                        .frame(width: 44, height: 44)
                                        .allowsHitTesting(false)
                                        .accessibilityHidden(true)
                                }
                            }
                            .accessibilityHidden(true)
                            Text(verbatim: step.displayText).font(.geist(14))
                                .foregroundStyle(step.done || step.dropped || faint ? Palette.ink2 : Palette.ink)
                                .animation(reduceMotion ? nil : .linear(duration: 0.3), value: step.done)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        if let acceptance = step.acceptance, !step.unverified {
                            Button { acceptanceDetail = acceptance.detail } label: {
                                Text(verbatim: acceptance.kind == "check" ? L.task.planChecked : L.task.planEvidence)
                                    .font(.geist(13)).frame(minHeight: 44)
                            }.buttonStyle(.plain).foregroundStyle(Palette.ink2)
                        }
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityValue(step.unverified ? L.task.planUnverified : index == current ? L.task.planDoing : step.done ? L.common.done : step.dropped ? L.task.planDropped : L.task.notDone)
                }
                .id(step.text)
            }
        }
        .onChange(of: completionSteps) { previous, current in
            // Ignore acceptance metadata updates while the checkmark is drawing.
            burstStep = planCompletionBurstStep(previous: previous, current: current, faint: faint)
        }
        .onDisappear { burstStep = nil }
        .sheet(isPresented: Binding(get: { acceptanceDetail != nil }, set: { if !$0 { acceptanceDetail = nil } })) {
            ScrollView {
                Text(verbatim: acceptanceDetail ?? "").font(.geistMono(14)).foregroundStyle(Palette.ink)
                    .textSelection(.enabled).padding()
            }.presentationDragIndicator(.visible)
        }
    }
}

extension TaskSummary {
    /// Whether the task is at work now: the server's own moving fact, a turn under way or something it left
    /// running, whatever the now line says. Its plan's first unticked step shows 进行中 then. An older server has no
    /// activity, or no moving in it, so its status and background decide.
    var moving: Bool {
        if let moving = activity?.moving { return moving }
        return status == "running" || !background.isEmpty
    }
}

/// A thin bar, filled as far as the steps are done, in the second ink.
struct PlanBar: View {
    let done: Int
    let total: Int

    var body: some View {
        GeometryReader { size in
            ZStack(alignment: .leading) {
                Capsule().fill(Palette.line)
                Capsule().fill(Palette.ink2).frame(width: total > 0 ? size.size.width * CGFloat(min(max(done, 0), total)) / CGFloat(total) : 0)
            }
        }
        .frame(height: 4)
    }
}
