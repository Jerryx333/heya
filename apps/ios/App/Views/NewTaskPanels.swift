import SwiftUI

// The New task page's panels: the folder, seat and
// dispatch buttons under the box each bring one up from the bottom, half the screen and up to all of it, and all three
// work alike: the title and Done, what goes with the pick held on top (the path, the seat's tiers, the roles), the
// choices under it. A choice takes at once and the tick moves to it (「选中需要复选已选中的」); the panel stays for
// the next one and goes with Done, a pull down or a tap above it. A system menu suits five or six short items, these
// lists run to a dozen seats.

/// A panel: the title and Done, `top` held in place while the choices scroll under it, the choices. At the largest
/// text sizes `top` scrolls with them, or it would leave them no room in half a screen.
struct PickerPanel<Top: View, Choices: View>: View {
    let title: String
    let note: String?
    /// A new value starts the choices over from the top, as another role's do.
    let listID: AnyHashable
    let top: Top
    let choices: (ScrollViewProxy) -> Choices
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var size

    init(_ title: String, note: String? = nil, listID: AnyHashable = 0, @ViewBuilder top: () -> Top,
         @ViewBuilder choices: @escaping (ScrollViewProxy) -> Choices) {
        self.title = title
        self.note = note
        self.listID = listID
        self.top = top()
        self.choices = choices
    }

    var body: some View {
        let pinned = !size.isAccessibilitySize
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .firstTextBaseline, spacing: 12) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(verbatim: title).font(.geist(20, .semibold)).foregroundStyle(Palette.inkStrong)
                        .accessibilityAddTraits(.isHeader)
                    if let note {
                        Text(verbatim: note).font(.geist(13)).foregroundStyle(Palette.ink2)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                Spacer(minLength: 0)
                Button { dismiss() } label: { Text(L.common.done).font(.geist(16, .semibold)).foregroundStyle(Palette.accent) }
                    .hitArea(width: 48, height: 30)
            }
            .padding(.leading, 20).padding(.trailing, 12).padding(.top, 20).padding(.bottom, 12)
            if pinned { top.padding(.horizontal, 16).padding(.bottom, 14) }
            // The choices pass under this line as they scroll, and `top` with them at the largest text sizes: a pick
            // lower down brings them up as the panel opens, and with no line they were cut off mid-row.
            Rectangle().fill(Palette.line).frame(height: 1)
            ScrollViewReader { proxy in
                ScrollView {
                    VStack(alignment: .leading, spacing: 0) {
                        if !pinned { top.padding(.bottom, 16) }
                        choices(proxy)
                    }
                    .padding(.horizontal, 16).padding(.top, 14).padding(.bottom, 28)
                }
                .id(listID)
            }
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        .panelGround()
    }
}

/// Where the task works: a path typed on top; under it Default and the folders tasks used lately, as the Mac's folder
/// menu has them.
struct FolderPanel: View {
    let dirs: [String]
    @Binding var cwd: String
    @FocusState private var typing: Bool

    var body: some View {
        let path = cwd.trimmingCharacters(in: .whitespacesAndNewlines)
        PickerPanel(L.newTask.folder) {
            HStack(spacing: 10) {
                Image(systemName: "folder").font(.geist(15)).foregroundStyle(Palette.ink2).accessibilityHidden(true)
                TextField(L.newTask.fullPath, text: $cwd)
                    .font(.geistMono(15)).foregroundStyle(Palette.ink)
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
                    .submitLabel(.done)
                    .focused($typing)
                if !cwd.isEmpty {
                    Button { cwd = "" } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(Palette.ink3) }
                        .accessibilityLabel(L.newTask.clearPath)
                }
            }
            .padding(.horizontal, 14).frame(minHeight: 48)
            .background(Palette.card, in: RoundedRectangle(cornerRadius: Metrics.controlRadius, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: Metrics.controlRadius, style: .continuous)
                .strokeBorder(typing ? Palette.accentLine : Palette.line, lineWidth: 1))
        } choices: { proxy in
            PanelCard {
                PanelRow(L.seats.defaultValue, second: L.newTask.folderDefault, on: path.isEmpty) {
                    cwd = ""
                    typing = false
                }
            }
            if !dirs.isEmpty {
                PanelHeader(L.home.recent)
                PanelCard {
                    ForEach(Array(dirs.enumerated()), id: \.element) { index, dir in
                        if index > 0 { PanelRule(inset: 14) }
                        PanelRow(NewTaskView.shortPath(dir), mono: true, on: path == dir) {
                            cwd = dir
                            typing = false
                        }
                        .pickMark(path == dir)
                    }
                }
                .onAppear { if dirs.contains(path) { proxy.scrollTo(PanelPick.id, anchor: .bottom) } }
            }
        }
    }
}

/// Which computer the task runs on: Auto lets heya hand it to the idlest; the Mac Heya talks to or
/// another of the account's keeps it there. One that is offline or has no free slot is greyed with why.
struct ComputerPanel: View {
    let model: SeatsModel
    @Binding var computer: String
    /// The model picked runs only on the Mac Heya is connected to: the others are greyed out.
    var stay = false

    var body: some View {
        PickerPanel(L.newTask.computer, note: L.newTask.computerNote) {
            EmptyView()
        } choices: { _ in
            PanelCard {
                PanelRow(L.newTask.computerAuto, second: L.newTask.computerAutoNote, on: computer.isEmpty) { computer = "" }
                PanelRule(inset: 14)
                PanelRow(model.hostName ?? L.newTask.computerHost, second: model.hostName == nil ? nil : L.newTask.computerHost,
                         on: computer == "local") { computer = "local" }
                ForEach(model.computers) { other in
                    PanelRule(inset: 14)
                    let notice = Self.compatibilityText(other.compatibility)
                    PanelRow(other.name, second: notice ?? (stay ? L.newTask.computerModelHere : Self.stateText(other.state)),
                             on: computer == other.id,
                             off: notice != nil || (stay || other.state != .online) && computer != other.id) { computer = other.id }
                }
            }
        }
    }

    static func compatibilityText(_ value: String?) -> String? {
        switch value {
        case "peer-too-old": return L.newTask.computerPeerTooOld
        case "local-too-old": return L.newTask.computerLocalTooOld
        default: return nil
        }
    }

    static func stateText(_ state: OtherComputer.State) -> String? {
        switch state {
        case .online: return nil
        case .offline: return L.newTask.computerOffline
        case .full: return L.newTask.computerFull
        }
    }
}

/// Who leads the task, on what model and at what tier, picked together: on top the models the seat offers
/// this task, as the Mac's Model chip (; the seat keeps its own), and the tiers the model takes; the seats
/// under them. A model or tier the seat picked next does not take goes back to Default (NewTaskView).
struct LeadPanel: View {
    let model: SeatsModel
    @Binding var seat: String
    @Binding var taskModel: String
    @Binding var effort: String
    /// The computer picked; another one greys out the seats only the Mac Heya is connected to runs.
    var computer = ""

    var body: some View {
        PickerPanel(L.newTask.seat) {
            VStack(alignment: .leading, spacing: 14) {
                let options = model.taskModels(forLead: seat)
                if !options.isEmpty {
                    ModelPills(options: options, own: model.ownModelLabel(forLead: seat), taskModel: $taskModel)
                }
                TierPills(tiers: model.efforts(forLead: seat, model: taskModel),
                          fallback: model.defaultEffort(forLead: seat, model: taskModel), effort: $effort)
            }
        } choices: { proxy in
            SeatChoices(model: model,
                        defaultLine: model.defaultTaskLead.map { L.newTask.mainSeat(NewTaskView.withEffort($0)) } ?? L.seats.noSeat,
                        noneLine: nil, seats: model.leadOptions, mergeIdentities: true, selected: seat.isEmpty ? nil : seat, proxy: proxy,
                        away: { model.awayNote($0, computer: computer) }) {
                seat = $0 ?? ""
            }
        }
    }
}

/// Who the task can dispatch to, role by role: what each role has now side by side on top, the choices for the one
/// picked out under them. Default follows the Mac's settings and says what heya gives the role; None and a seat are
/// this task's own picks, and Default takes a pick back, as on the Mac.
struct DispatchPanel: View {
    let model: SeatsModel
    @Binding var allow: [SeatRole: String]
    @State private var role: SeatRole = .write

    var body: some View {
        PickerPanel(L.newTask.dispatch, note: L.newTask.dispatchNote, listID: role) {
            RoleTabs(role: $role) { model.dispatchValue(for: $0, allow) }
        } choices: { proxy in
            SeatChoices(model: model, defaultLine: model.dispatchDefaultLine(for: role), noneLine: L.newTask.notForTask,
                        seats: model.allowOptions(for: role, keeping: allow[role] ?? ""), selected: allow[role],
                        proxy: proxy) { allow[role] = $0 }
        }
    }
}

/// The choices for a seat: Default first saying who it comes to, None when the list has one, the seats that are on,
/// then those switched off, greyed out, so a seat does not seem to have gone; each seat shows what it is doing, the
/// model it runs and its tier, as the Seats page does.
struct SeatChoices: View {
    let model: SeatsModel
    let defaultLine: String
    /// The None row's second line; nil: no None (a task is always led, by a seat or Default).
    let noneLine: String?
    let seats: [Seat]
    var mergeIdentities = false
    /// nil for Default, "" for None, else a seat's name.
    let selected: String?
    let proxy: ScrollViewProxy
    /// Why a seat that is on cannot be picked for this task (the computer picked cannot run it), nil when it can.
    var away: (Seat) -> String? = { _ in nil }
    let pick: (String?) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            PanelCard {
                PanelRow(L.seats.defaultValue, second: defaultLine, on: selected == nil) { pick(nil) }
                if let noneLine {
                    PanelRule(inset: 14)
                    PanelRow(L.seats.none, second: noneLine, on: selected == "") { pick("") }
                }
            }
            let groups = panelSeatGroups(seats, keeping: selected, merge: mergeIdentities, isOff: { model.isOff($0.name) })
            group(L.newTask.seats, groups.on)
            group(L.newTask.off, groups.off)
        }
        // A pick further down comes into view as the panel comes up, its bottom lined up on the list's, which stops short
        // of the home indicator's strip. One in full view stays put, the heading with it, as the list cannot scroll
        // above its top. Lining the pick up on a fixed point moved rows that showed
        // already; measuring the panel caught it at full height, before it settles at half, and left a pick
        // halfway down hidden.
        .onAppear {
            if let selected, !selected.isEmpty { proxy.scrollTo(PanelPick.id, anchor: .bottom) }
        }
    }

    @ViewBuilder private func group(_ name: String, _ list: [Seat]) -> some View {
        if !list.isEmpty {
            PanelHeader(name)
            PanelCard {
                ForEach(Array(list.enumerated()), id: \.element.id) { index, seat in
                    if index > 0 { PanelRule(inset: 56) }
                    let paused = model.isOff(seat.name), awayNote = paused ? nil : away(seat)
                    let off = paused || (awayNote != nil && selected != seat.name)
                    PanelRow(seat.shortName, mark: seat, second: awayNote ?? model.panelDetail(for: seat),
                             status: off ? nil : model.statuses[seat.name], on: selected == seat.name, off: off) {
                        pick(seat.name)
                    }
                    .pickMark(selected == seat.name)
                }
            }
        }
    }
}

/// The seat's tiers on top of its panel: Default saying which one it comes to, then each the seat's model takes; a
/// seat without tiers (a local model) has none to pick.
struct TierPills: View {
    let tiers: [String]
    let fallback: String?
    @Binding var effort: String

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(L.newTask.effort).font(.geist(14, .semibold)).foregroundStyle(Palette.ink2).padding(.leading, 4)
                .accessibilityAddTraits(.isHeader)
            if tiers.isEmpty {
                Text(L.newTask.fixedEffort).font(.geist(14)).foregroundStyle(Palette.ink2).padding(.leading, 4)
            } else {
                FlowLayout(spacing: 8) {
                    PanelPill(NewTaskView.defaulted(fallback.map { SeatEffort.label($0) }), on: effort.isEmpty) { effort = "" }
                    ForEach(tiers, id: \.self) { tier in
                        PanelPill(SeatEffort.label(tier), on: effort == tier) { effort = tier }
                    }
                }
            }
        }
    }
}

/// The models the seat offers this task: Default, the seat's own, first, then each; the pick goes with this
/// task only.
struct ModelPills: View {
    let options: [ModelOption]
    let own: String?
    @Binding var taskModel: String

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(L.status.model).font(.geist(14, .semibold)).foregroundStyle(Palette.ink2).padding(.leading, 4)
                .accessibilityAddTraits(.isHeader)
            FlowLayout(spacing: 8) {
                PanelPill(NewTaskView.defaulted(own), on: taskModel.isEmpty) { taskModel = "" }
                ForEach(options, id: \.id) { option in
                    PanelPill(option.label, on: taskModel == option.id) { taskModel = option.id }
                }
            }
        }
    }
}

/// The roles side by side on top of the dispatch panel, each with what it has now; the choices under them are the
/// one picked out's. One above the other at the largest text sizes.
struct RoleTabs: View {
    @Binding var role: SeatRole
    let value: (SeatRole) -> String
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        let layout = size.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 8)) : AnyLayout(HStackLayout(spacing: 8))
        layout {
            ForEach(SeatRole.allCases) { item in
                let on = item == role
                Button { role = item } label: {
                    VStack(spacing: 2) {
                        Text(verbatim: item.dispatchName).font(.geist(15, .semibold))
                            .foregroundStyle(on ? Palette.inkStrong : Palette.ink)
                        Text(verbatim: value(item)).font(.geist(12.5)).foregroundStyle(Palette.ink2)
                            .lineLimit(1).minimumScaleFactor(0.8)
                    }
                    .frame(maxWidth: .infinity).padding(.vertical, 8).padding(.horizontal, 6)
                    .background(on ? Palette.accentSoft : Palette.card, in: RoundedRectangle(cornerRadius: Metrics.controlRadius, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: Metrics.controlRadius, style: .continuous)
                        .strokeBorder(on ? Palette.accentLine : Palette.line, lineWidth: on ? 1.5 : 1))
                    .contentShape(Rectangle())
                }
                .buttonStyle(PressStyle())
                .accessibilityElement(children: .combine)
                .accessibilityAddTraits(on ? .isSelected : [])
            }
        }
    }
}

/// A choice among a few laid side by side: tinted and ticked when it is the pick. One that cannot be picked fades
/// and takes no taps.
struct PanelPill: View {
    let title: String
    let on: Bool
    /// Not pickable now (a tier no computer runs).
    var off = false
    let action: () -> Void

    init(_ title: String, on: Bool, off: Bool = false, action: @escaping () -> Void) {
        self.title = title
        self.on = on
        self.off = off
        self.action = action
    }

    var body: some View {
        Button(action: action) {
            HStack(spacing: 5) {
                if on {
                    Image(systemName: "checkmark").font(.geist(12, .semibold)).foregroundStyle(Palette.accent)
                        .accessibilityHidden(true)
                }
                Text(verbatim: title).font(.geist(14)).foregroundStyle(on ? Palette.inkStrong : Palette.ink)
            }
            .padding(.horizontal, 13).frame(minHeight: 36)
            .background(on ? Palette.accentSoft : Palette.card, in: RoundedRectangle(cornerRadius: Metrics.controlRadius, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: Metrics.controlRadius, style: .continuous)
                .strokeBorder(on ? Palette.accentLine : Palette.line, lineWidth: on ? 1.5 : 1))
            .opacity(off ? 0.45 : 1)
            .contentShape(Rectangle())
        }
        .buttonStyle(PressStyle())
        .disabled(off)
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}

/// One choice in a panel's list: a seat's letter, the name and a second line, a tick when it is the pick. One that
/// cannot be picked (a seat switched off) fades, as such an item does in the system's lists.
struct PanelRow: View {
    let title: String
    var mono = false
    var mark: Seat?
    var second: String?
    var status: SeatStatus?
    let on: Bool
    var off = false
    let action: () -> Void

    init(_ title: String, mono: Bool = false, mark: Seat? = nil, second: String? = nil, status: SeatStatus? = nil,
         on: Bool, off: Bool = false, action: @escaping () -> Void) {
        self.title = title
        self.mono = mono
        self.mark = mark
        self.second = second
        self.status = status
        self.on = on
        self.off = off
        self.action = action
    }

    var body: some View {
        let line = [status?.rowText(now: Date()), second].compactMap { $0 }.joined(separator: " · ")
        Button(action: action) {
            HStack(spacing: 12) {
                if let mark { SeatLetter(label: mark.shortName, size: 30) }
                VStack(alignment: .leading, spacing: 3) {
                    Text(verbatim: title).font(mono ? .geistMono(15) : .geist(16)).foregroundStyle(Palette.ink)
                        .fixedSize(horizontal: false, vertical: true)
                    if !line.isEmpty {
                        HStack(spacing: 5) {
                            if let status { StatusDot(state: status.state) }
                            Text(verbatim: line).font(.geist(13))
                                .foregroundStyle(status?.state == .error ? Palette.danger : Palette.ink2)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
                Spacer(minLength: 8)
                if on {
                    Image(systemName: "checkmark").font(.geist(15, .semibold)).foregroundStyle(Palette.accent)
                        .accessibilityHidden(true)
                }
            }
            .padding(.horizontal, 14).padding(.vertical, 9).frame(minHeight: 52)
            .opacity(off ? 0.45 : 1)
            .contentShape(Rectangle())
        }
        .buttonStyle(RowButtonStyle())
        .disabled(off)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}

/// What brings a pick further down a panel's list into view.
enum PanelPick {
    static let id = "\u{0}pick"
}

extension View {
    /// Marks the pick's bottom, for `PanelPick` to line up on the list's. Nothing is hung under it: the panel stands on
    /// the screen's bottom (`UIDesignRequiresCompatibility`) and the list stops short of the home indicator's
    /// strip, clear enough; room hung under that nudged a pick already in full view, and at the largest text sizes cut
    /// the tiers above. Floating, as iOS 26 draws it, the panel's round bottom cut 40 points.
    func pickMark(_ on: Bool) -> some View {
        background(alignment: .bottom) {
            if on { Color.clear.frame(height: 0).id(PanelPick.id) }
        }
    }
}

/// A group's name over its card.
struct PanelHeader: View {
    let name: String
    init(_ name: String) { self.name = name }

    var body: some View {
        Text(verbatim: name).font(.geist(14, .semibold)).foregroundStyle(Palette.ink2)
            .padding(.leading, 4).padding(.top, 20).padding(.bottom, 6)
            .accessibilityAddTraits(.isHeader)
    }
}

struct PanelCard<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        VStack(spacing: 0) { content }
            .background(Palette.card)
            .clipShape(RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous).strokeBorder(Palette.line, lineWidth: 1))
    }
}

struct PanelRule: View {
    let inset: CGFloat

    var body: some View { Rectangle().fill(Palette.line).frame(height: 1).padding(.leading, inset) }
}

/// Keep the task to the selected seat's maker alone: one switch, on to lock, off to let any model help
///. A seat with no maker (Default) has nothing to lock to, so the switch stays
/// off there. No 「我知道了」 gate: the notice is a reminder, not a hurdle.
struct LockPanel: View {
    let model: SeatsModel
    @Binding var seat: String
    @Binding var locked: Bool
    var exactMaker: String? = nil

    var body: some View {
        PickerPanel(L.newTask.lock, note: L.newTask.lockNote) {
            EmptyView()
        } choices: { _ in
            if let options = model.lockOptions {
                PanelCard { lockRow }
                PanelHeader(L.newTask.lockLimits)
                PanelCard {
                    VStack(alignment: .leading, spacing: 8) {
                        ForEach(options.notice, id: \.self) { line in
                            Text(verbatim: "· " + line).font(.geist(13)).foregroundStyle(Palette.ink2).lineSpacing(2)
                        }
                    }
                    .padding(14)
                }
            }
        }
    }

    /// The one switch; the second line says which maker it locks to, or to pick a seat first.
    private var lockRow: some View {
        Toggle(isOn: $locked) {
            VStack(alignment: .leading, spacing: 3) {
                Text(verbatim: L.newTask.lockSelected).font(.geist(16)).foregroundStyle(Palette.ink)
                Text(verbatim: secondLine).font(.geist(13)).foregroundStyle(Palette.ink2)
            }
        }
        .tint(Palette.accent)
        .disabled(exactMaker == nil && model.seatMaker(seat) == nil)
        .padding(.horizontal, 14).padding(.vertical, 9).frame(minHeight: 52)
    }

    private var secondLine: String {
        if let exactMaker { return L.newTask.lockTo(exactMaker) }
        if let maker = model.seatMaker(seat) { return L.newTask.lockTo(maker.label) }
        return L.newTask.pickBeforeLock
    }
}


/// New task's model source in three steps, as the Mac's menus: the maker first, one pill each; then the
/// models that maker offers, one a row; then the tiers the model picked takes. A maker only changes what is listed
/// under it; the panel opens on the maker of the model in use.
struct ExactModelPanel: View {
    let options: TaskOptions
    /// The makers heya knows, for their names (`SeatsModel.lockOptions`); one not in it goes by its first model's label.
    var makers: [TaskLockChoice] = []
    @Binding var choice: String
    @Binding var effort: String
    @Binding var computer: String

    /// The maker whose models are listed; nil is the maker-less group. `picked` tells that from not having picked yet.
    @State private var maker: String?
    @State private var picked = false

    var body: some View {
        let groups = options.modelGroups()
        PickerPanel(L.newTask.seat) {
            makerPills(groups)
        } choices: { _ in
            if let group = group(groups) { models(group) }
            efforts
        }
    }

    /// Step one: a pill a maker, in the order each first offers a model, the maker-less ones as 其他. One maker alone
    /// has nothing to switch between, so the row stays away.
    @ViewBuilder private func makerPills(_ groups: [TaskOptions.ModelGroup]) -> some View {
        if groups.count > 1 {
            FlowLayout(spacing: 8) {
                ForEach(groups) { group in
                    PanelPill(makerName(group), on: self.group(groups)?.maker == group.maker) {
                        maker = group.maker
                        picked = true
                    }
                }
            }
        }
    }

    /// Step two: that maker's models, one a row, what the pick would run on and what stops it on the second line.
    private func models(_ group: TaskOptions.ModelGroup) -> some View {
        PanelCard {
            ForEach(Array(group.models.enumerated()), id: \.element.id) { index, model in
                if index > 0 { PanelRule(inset: 14) }
                PanelRow(model.label, second: note(model), on: choice == model.choice, off: off(model)) {
                    pick(model)
                }
                .pickMark(choice == model.choice)
            }
        }
    }

    /// Step three: the tiers the model picked takes, light to heavy, the metered account's none-tier 默认 last; a
    /// model with no named tier has nothing to pick and stays away.
    @ViewBuilder private var efforts: some View {
        if let model = selectedModel, model.efforts.contains(where: { $0 != nil }) {
            PanelHeader(L.newTask.effort)
            FlowLayout(spacing: 8) {
                ForEach(Array(tiers(model).enumerated()), id: \.offset) { _, tier in
                    let state = availability(model, tier)
                    PanelPill(tierTitle(model, tier), on: effort == (tier ?? ""), off: state.off) {
                        effort = tier ?? ""
                        // On Auto a tier only a metered computer runs pins that computer, as a model does.
                        if let metered = state.metered { computer = metered.id }
                    }
                }
            }
        }
    }

    private var selectedModel: TaskOptions.Model? {
        options.models.first { $0.choice == choice } ?? options.models.first
    }

    /// The maker whose models are listed: the one picked, else the one the model in use belongs to, else the first.
    private func group(_ groups: [TaskOptions.ModelGroup]) -> TaskOptions.ModelGroup? {
        if picked, let found = groups.first(where: { $0.maker == maker }) { return found }
        return groups.first { $0.models.contains { $0.choice == choice } } ?? groups.first
    }

    private func makerName(_ group: TaskOptions.ModelGroup) -> String {
        guard let maker = group.maker else { return L.newTask.otherMaker }
        if let label = makers.first(where: { $0.maker == maker })?.label, !label.isEmpty { return label }
        return group.models.first?.label ?? maker
    }

    private func tiers(_ model: TaskOptions.Model) -> [String?] {
        // Light to heavy as the Mac's menu (tierOrder), not the backend's by-name high, low, max….
        SeatEffort.ordered(model.efforts.compactMap { $0 }) + (model.efforts.contains { $0 == nil } ? [nil] : [])
    }

    /// The tier a model would go out on now: the one picked where the model takes it, else the one `TaskOptions.effort`
    /// puts in its place.
    private func effectiveTier(_ model: TaskOptions.Model) -> String? {
        options.effort(model.choice, effort.isEmpty ? nil : effort, computer)
    }

    private struct Availability {
        let cell: TaskOptions.Cell?
        let metered: TaskOptions.Computer?
        let off: Bool
    }

    private func availability(_ model: TaskOptions.Model, _ tier: String?) -> Availability {
        let cell = options.cell(model.choice, tier, computer)
        let metered = computer.isEmpty ? options.autoMetered(model.choice, tier) : nil
        let off = metered == nil && (cell == nil || cell?.state == "blocked"
                                     || computer.isEmpty && cell?.state != "ready")
        return Availability(cell: cell, metered: metered, off: off)
    }

    /// The second line: the computer that would bill for it, else what the cell says (a reason, or 按量 to confirm).
    private func note(_ model: TaskOptions.Model) -> String? {
        let state = availability(model, effectiveTier(model))
        return state.metered.map { "\(L.api.metered) · \($0.name)" } ?? state.cell?.note
    }

    /// Greyed out only when no tier of the model can be run here.
    private func off(_ model: TaskOptions.Model) -> Bool {
        let tiers: [String?] = model.efforts.isEmpty ? [nil] : model.efforts
        return tiers.allSatisfy { availability(model, $0).off }
    }

    private func tierTitle(_ model: TaskOptions.Model, _ tier: String?) -> String {
        let name = tier.map { SeatEffort.label($0) } ?? L.newTask.effortDefault
        let state = availability(model, tier)
        let metered = state.metered != nil || state.cell?.state == "metered-consent"
        return metered ? name + " · " + L.api.metered : name
    }

    /// A model takes: the tier kept if it still takes it, else cleared for `TaskOptions.effort` to fill in; on Auto a
    /// model only a metered computer runs pins that computer.
    private func pick(_ model: TaskOptions.Model) {
        let keeps = effort.isEmpty || model.efforts.contains { $0 == effort }
        let tier = options.effort(model.choice, keeps && !effort.isEmpty ? effort : nil, computer)
        choice = model.choice
        if !keeps { effort = "" }
        if computer.isEmpty, let metered = options.autoMetered(model.choice, tier) {
            computer = metered.id
        }
    }
}

struct ExactComputerPanel: View {
    let options: TaskOptions
    let choice: String
    let effort: String?
    @Binding var computer: String
    var body: some View {
        PickerPanel(L.newTask.computer, note: L.newTask.computerNote) { EmptyView() } choices: { _ in
            PanelCard {
                let auto = options.cell(choice, effort, "")
                PanelRow(L.newTask.computerAuto, second: auto?.note ?? L.newTask.computerAutoNote,
                         on: computer.isEmpty, off: auto?.state != "ready") { computer = "" }
                ForEach(options.computers) { item in
                    let cell = options.cell(choice, effort, item.id)
                    PanelRule(inset: 14)
                    PanelRow(item.name, second: cell?.note, on: computer == item.id,
                             off: cell == nil || cell?.state == "blocked") { computer = item.id }
                }
            }
        }
    }
}
