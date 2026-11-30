import SwiftUI

/// The model in a task's box line (TaskDetailView), the menu that switches it.
struct TaskModelMenu: View {
    let task: TaskSummary
    let chat: ChatModel
    let model: TaskPanelModel
    /// A switch to a model billed by use, waiting for the owner's yes: for this task and this switch only.
    @State private var metered: MeteredSwitch?

    private struct MeteredSwitch: Identifiable {
        let id = UUID()
        let name: String
        let run: () async -> Void
    }

    /// Runs the switch at once, or, billed by use, after the owner confirms it.
    private func pick(_ name: String, metered isMetered: Bool, _ run: @escaping (Bool) async -> Void) {
        if isMetered { metered = MeteredSwitch(name: name) { await run(true) } } else { Task { await run(false) } }
    }

    private func meteredName(_ name: String, _ isMetered: Bool) -> String { isMetered ? "\(name) · \(L.api.metered)" : name }

    /// A seat (by its name) on an account billed by use; an older server says no billing, and nothing is asked.
    private func meteredSeat(_ name: String) -> Bool {
        chat.seats.leadSeat(name)?.metered ?? chat.seats.seats.first { $0.name == name }?.metered ?? false
    }

    /// What its session runs on: the real model once known, else the seat (and the tier picked for it); a task
    /// another computer runs exactly goes by its selection, never by the kind stored for it here.
    private func modelName(_ task: TaskSummary) -> String {
        if let actual = task.actual { return actual.label }
        if let selection = task.selectionOnlyModel { return selectionName(selection) }
        let seat = task.seatKey.isEmpty ? L.seats.defaultValue : SeatAvatar.label(for: task.seatKey, table: chat.seats.seats)
        return task.effort.map { "\(seat) · \(SeatEffort.label($0))" } ?? seat
    }

    var body: some View {
        Group {
            if let selection = task.selectionOnlyModel {
                selectionMenu(selection)
            } else {
                seatMenu
            }
        }
        .task {
            // The model table is asked for a task of another computer's; it is not New task's draft table.
            if task.selectionOnlyModel != nil, chat.seats.taskSelectionOptions == nil { await chat.seats.loadTaskSelectionOptions() }
        }
        .confirmationDialog(metered.map { L.task.meteredSwitch($0.name) } ?? "",
                            isPresented: Binding(get: { metered != nil }, set: { if !$0 { metered = nil } }),
                            titleVisibility: .visible, presenting: metered) { item in
            Button(L.common.`continue`) { Task { await item.run() } }
            Button(L.common.cancel, role: .cancel) {}
        }
    }

    /// The model in the box's small line switches it, as New task's panel ( 「应该跟新任务那里一样，
    /// 可以选择模型和强度」): the models of the seat leading it, its tiers for the model it is on, then the other seats
    /// it can move to. A seat with no models of its own to offer lists just the seats, as before. The tier stays when
    /// it fits; an ended task, or one with no seats to offer, shows it as words.
    private var seatMenu: some View {
        let name = modelName(task)
        let label = Text(verbatim: name).font(.geist(9.5))
            .foregroundStyle(task.actual?.switchedFrom == nil ? Palette.ink3 : Palette.danger)
        let seats = task.switchSeats(from: chat.seats.taskLeadSeats(keeping: task.seat ?? ""), lock: chat.seats.lockOptions)
        if ["running", "idle"].contains(task.status), let current = task.seat, !seats.isEmpty {
            let models = chat.seats.taskModels(forLead: current)
            let on = task.model ?? chat.seats.leadSeat(current)?.model ?? ""
            let tiers = chat.seats.leadSeat(current)?.adapter == "native-api" ? [] : models.isEmpty ? SeatEffort.values : chat.seats.efforts(forLead: current, model: on)
            let identityRows = identitySeats(seats, keeping: current)
            let others = models.isEmpty ? identityRows : identityRows.filter { $0.name != current }
            // The seat it is on bills by use: its models and tiers say 按量 and ask too, as any metered seat does.
            let here = meteredSeat(current)
            return AnyView(Menu {
                if !models.isEmpty {
                    Section(L.status.model) {
                        ForEach(models, id: \.id) { option in
                            Button {
                                // A tier the model takes stays; else the one New task falls to for it (codex-sol 评审).
                                let effort = task.effort.flatMap { option.efforts.contains($0) ? $0 : nil }
                                    ?? chat.seats.defaultEffort(forLead: current, model: option.id)
                                pick(option.label, metered: here) { await model.switchSeat(current, effort: effort, model: option.id, meteredOk: $0) }
                            } label: {
                                let shown = meteredName(option.label, here)
                                if option.id == on { Label(shown, systemImage: "checkmark") } else { Text(shown) }
                            }
                        }
                    }
                }
                if !tiers.isEmpty {
                    Section(L.newTask.effort) {
                        ForEach(tiers, id: \.self) { value in
                            Button { pick(name, metered: here) { await model.switchSeat(current, effort: value, meteredOk: $0) } } label: {
                                let shown = meteredName(SeatEffort.label(value), here)
                                if value == task.effort { Label(shown, systemImage: "checkmark") } else { Text(shown) }
                            }
                        }
                    }
                }
                if !others.isEmpty {
                    Section(models.isEmpty ? L.status.model : L.newTask.seat) {
                        ForEach(others, id: \.name) { seat in
                            let seatMetered = meteredSeat(seat.name)
                            Button { pick(seat.label, metered: seatMetered) { await model.switchSeat(seat.name, effort: task.effort, meteredOk: $0) } } label: {
                                let name = meteredName(seatName(seat, among: seats), seatMetered)
                                if seat.name == current { Label(name, systemImage: "checkmark") } else { Text(name) }
                            }
                        }
                    }
                }
            } label: {
                HStack(spacing: 2) {
                    label
                    Image(systemName: "chevron.up.chevron.down").font(.geist(7)).foregroundStyle(Palette.ink3).accessibilityHidden(true)
                }
                .hitArea(width: 60, height: 12)
            }
            .disabled(model.busy)
            .accessibilityLabel(L.task.switchModelHint(name)))
        } else {
            return AnyView(label)
        }
    }

    /// A task another computer runs exactly: New task's own models for that computer and the tiers it
    /// runs there, sent as a selection; the turn under way finishes on the old one.
    private func selectionMenu(_ selection: TaskSelection) -> some View {
        let name = selectionName(selection)
        let label = Text(verbatim: name).font(.geist(9.5)).foregroundStyle(Palette.ink3)
        let choices = chat.seats.taskSelectionOptions.map { selectionChoices($0) } ?? []
        if ["running", "idle"].contains(task.status), !choices.isEmpty {
            let choice = selectionKey(selection)
            return AnyView(Menu {
                ForEach(choices) { item in
                    // Only billed by use there: the model says 按量, and so does each such tier.
                    Menu(meteredName(item.option.label, item.tiers.allSatisfy(\.metered))) {
                        ForEach(item.tiers, id: \.tier) { entry in
                            Button {
                                let next = TaskSelection(model: item.option.selection, effort: entry.tier)
                                pick(item.option.label, metered: entry.metered) { await model.switchSelection(next, meteredOk: $0) }
                            } label: {
                                let shown = meteredName(SeatEffort.label(entry.tier), entry.metered)
                                if item.option.choice == choice && entry.tier == selection.effort {
                                    Label(shown, systemImage: "checkmark")
                                } else {
                                    Text(shown)
                                }
                            }
                        }
                    }
                }
            } label: {
                HStack(spacing: 2) {
                    label
                    Image(systemName: "chevron.up.chevron.down").font(.geist(7)).foregroundStyle(Palette.ink3).accessibilityHidden(true)
                }
                .hitArea(width: 60, height: 12)
            }
            .disabled(model.busy)
            .accessibilityLabel(L.task.switchModelHint(name)))
        } else {
            return AnyView(label)
        }
    }

    /// One model on the table with the tiers the computer running the task takes it at.
    private struct SelectionChoice: Identifiable {
        let option: TaskOptions.Model
        let tiers: [TaskOptions.SwitchTier]
        var id: String { option.choice }
    }

    /// New task's table limited to that computer: a model with no tier there it runs ready or billed by use is not
    /// offered; a metered one is marked and asks first.
    private func selectionChoices(_ options: TaskOptions) -> [SelectionChoice] {
        let computer = task.selectionComputer
        return options.models.compactMap { option in
            let tiers = options.switchTiers(option, on: computer)
            return tiers.isEmpty ? nil : SelectionChoice(option: option, tiers: tiers)
        }
    }

    /// The table's choice: the id lowercased, as the server writes it.
    private func selectionKey(_ selection: TaskSelection) -> String { "\(selection.model.ns)/\(selection.model.id.lowercased())" }

    /// New task's label for the model when its table is here, else the model's own id; its tier after it.
    private func selectionName(_ selection: TaskSelection) -> String {
        let key = selectionKey(selection)
        let name = chat.seats.taskSelectionOptions?.models.first { $0.choice == key }?.label ?? TaskActual.name(selection.model.id)
        return selection.effort.map { "\(name) · \(SeatEffort.label($0))" } ?? name
    }

    /// A seat's name in the switch menu, with its tier when another seat there has the same name (two seats on
    /// Opus 5.5 read 「Opus 5.5 · low」「Opus 5.5 · medium」).
    private func seatName(_ seat: Seat, among seats: [Seat]) -> String {
        guard seats.contains(where: { $0.name != seat.name && $0.label == seat.label }), let effort = seat.effort, !effort.isEmpty else { return seat.label }
        return "\(seat.label) · \(SeatEffort.label(effort))"
    }
}

private extension TaskSummary {
    /// A task another computer runs exactly: it has a selection and no seat here. A local task that
    /// started exact still names its seat and keeps its seat menu.
    var selectionOnlyModel: TaskSelection? {
        guard let selection, (seat ?? "").isEmpty else { return nil }
        return selection
    }

    /// The computer the task runs on, as New task's table names it; "" on this Mac or from an older server.
    var selectionComputer: String {
        guard let machine, machine.hasPrefix("peer:") else { return "" }
        return String(machine.dropFirst("peer:".count))
    }
}
