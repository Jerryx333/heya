import SwiftUI

struct NewTaskView: View {
    let model: SeatsModel
    /// Opens a task this form started, from its toast.
    let onOpen: (Int) -> Void
    /// Where 要事's 开新任务  hands what goes in the box.
    var chat: ChatModel? = nil
    @State private var images = ImageDraft()
    @State private var cwd = ""
    @State private var autopilot = false
    /// What to do, kept when the App goes  with the other boxes' words in `Drafts`; a form with no chat keeps
    /// its own.
    @State private var ownPrompt = ""
    private var prompt: String {
        get { chat?.drafts.newTask ?? ownPrompt }
        nonmutating set { if let chat { chat.drafts.newTask = newValue } else { ownPrompt = newValue } }
    }
    @State private var seat = ""
    @State private var effort = ""
    /// This task's own model (as the Mac's Model chip); "" runs on the seat's own.
    @State private var taskModel = ""
    /// The seat `taskModel` was picked for (Default's is the main chat's): a pick counts only while the task goes
    /// with that seat, as the Mac's taskModelPick (codex-sol 评审).
    @State private var taskModelSeat = ""
    /// The leader and effort of the last task started here, kept across launches; nil until one is started.
    @AppStorage("heya.newTask.seat") private var savedSeat: String?
    @AppStorage("heya.newTask.effort") private var savedEffort = ""
    /// The model picked with the last task and the seat it ran on (Default's is the main chat's), as the Mac keeps it.
    @AppStorage("heya.newTask.model") private var savedModel = ""
    @AppStorage("heya.newTask.modelSeat") private var savedModelSeat = ""
    /// What the owner picked for this one task: a seat, or "" for 不用. A role not picked (Default) follows the Mac's
    /// settings.
    @State private var allow: [SeatRole: String] = [:]
    /// The computer it runs on: "" lets heya place it (the default each time), "local" the host, else an id.
    @State private var computer = ""
    @AppStorage("heya.newTask.choice") private var exactChoice = ""
    @AppStorage("heya.newTask.exactEffort") private var exactEffort = ""
    @State private var meteredPending = false
    private var exactModel: TaskOptions.Model? {
        model.taskOptions?.models.first { $0.choice == exactChoice } ?? model.taskOptions?.models.first
    }
    /// The tier the task goes out on: the one picked, or the one `TaskOptions.effort` puts in its place.
    private var exactTier: String? {
        let picked: String? = exactEffort.isEmpty ? nil : exactEffort
        guard let options = model.taskOptions, let exactModel else { return picked }
        return options.effort(exactModel.choice, picked, computer)
    }
    private var exactCell: TaskOptions.Cell? {
        exactModel.flatMap { model.taskOptions?.cell($0.choice, exactTier, computer) }
    }
    /// Whether the task is locked to the selected seat's maker alone.
    @State private var locked = false
    @State private var initialized = false
    /// The panel that is up, if one is.
    @State private var panel: Panel?
    private enum Panel: Hashable, Identifiable {
        case folder, lead, dispatch, lock, computer
        var id: Self { self }
    }
    /// The task last started here, in the toast above Start task.
    @State private var started: Int?
    @FocusState private var focus: Field?
    @Environment(\.dynamicTypeSize) private var size
    private enum Field { case prompt }

    /// 要事's 开新任务: its text in the box, what was being written kept after it.
    private func takeHandoff() {
        guard case let .newTask(text)? = chat?.takeHandoff({ if case .newTask = $0 { true } else { false } }) else { return }
        let rest = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        prompt = rest.isEmpty ? text : text + rest
        focus = .prompt
    }

    var body: some View {
        ScrollView {
            ZStack(alignment: .top) {
                // A tap off the box and the buttons puts the keyboard away (老板 「输入框为什么不是点击别的地方就收
                // 起？」), down to the page's foot: behind them, so the field, its card and the buttons keep their own
                // taps.
                Color.clear.containerRelativeFrame(.vertical)
                    .contentShape(Rectangle()).onTapGesture { focus = nil }
                VStack(alignment: .leading, spacing: 0) {
                    if let error = model.taskError {
                        Text(verbatim: error).font(.geist(14)).foregroundStyle(Palette.danger).padding(.bottom, 10)
                    }
                    promptCard
                    buttons.padding(.top, 12)
                    Toggle(L.autopilot.mode, isOn: $autopilot)
                        .disabled(locked || (!computer.isEmpty && computer != "local"))
                        .padding(.top, 12)
                }
                .padding(.horizontal, 16).padding(.bottom, 24)
                .background { Color.clear.contentShape(Rectangle()).onTapGesture { focus = nil } }
            }
        }
        .scrollDismissesKeyboard(.interactively)
        .disabled(model.creatingTask)
        .font(.geist(16)).foregroundStyle(Palette.ink).background(Palette.ground)
        .navigationBarTitleDisplayMode(.inline).tabTitle(L.newTask.title)
        .safeAreaInset(edge: .bottom) {
            VStack(spacing: 0) {
                startedToast
                Button { Task { await submit() } } label: {
                    if model.creatingTask { ProgressView().tint(Palette.onAccent) } else { Text(L.newTask.startTask) }
                }
                .buttonStyle(PrimaryButtonStyle(enabled: valid || model.creatingTask))
                .disabled(!valid)
                .padding(.horizontal, 16).padding(.top, 8).padding(.bottom, 10)
                .background(Palette.ground)
            }
            .animation(.easeOut(duration: 0.2), value: started)
        }
        .sheet(item: $panel) { panelView($0) }
        .confirmationDialog(L.newTask.meteredConsent, isPresented: $meteredPending, titleVisibility: .visible) {
            Button(L.newTask.startTask) { Task { await submit(meteredOk: true) } }
        }
        .task(id: optionsKey) { await refreshOptions() }
        .onAppear(perform: takeHandoff)
        .onChange(of: chat?.newTaskTick) { takeHandoff() }
        .task {
            guard !initialized else { return }
            initialized = true
            #if DEBUG
            if DesignDemoView.page == "newtask" || DesignDemoView.page == "newtask-friend" {
                prompt = "照暗色 A 稿核对首页与任务详情，保留细线表和状态形状。" // l10n:content 演示任务内容
                cwd = "/work/heya"
            }
            #endif
            model.taskError = nil
            await model.load()
            // The switches decide the defaults below: which seats are off, whether dispatch is.
            await model.loadStatus()
            await model.loadTaskDirs()
            await model.loadLockOptions()
            await model.loadComputers()
            seat = model.startingLeadSeat(saved: savedSeat)
            if model.leadSeat(seat)?.name == savedModelSeat, model.taskModel(forLead: seat, model: savedModel) != nil {
                taskModel = savedModel
                taskModelSeat = savedModelSeat
            }
            effort = model.efforts(forLead: seat, model: currentModel).contains(savedEffort) ? savedEffort : ""
            #if DEBUG
            // -HeyaDemoPanel dispatch|lock: that panel up, for screenshots (xcrun simctl cannot tap).
            switch DesignDemoView.argument("-HeyaDemoPanel") {
            case "dispatch": panel = .dispatch
            case "lock": panel = .lock
            default: break
            }
            #endif
        }
        // A tier the new seat's model does not take goes back to Default. The lock follows the seat; a seat with
        // no maker (Default) has nothing to lock to, so the lock lets go.
        // A model the new seat does not offer goes back to the seat's own, as on the Mac.
        .onChange(of: seat) { _, lead in
            if model.leadSeat(lead)?.name != taskModelSeat { taskModel = "" }
            if !effort.isEmpty, !model.efforts(forLead: lead, model: currentModel).contains(effort) { effort = "" }
            if locked, model.seatMaker(lead) == nil { locked = false }
        }
        .onChange(of: taskModel) { _, _ in
            if !effort.isEmpty, !model.efforts(forLead: seat, model: currentModel).contains(effort) { effort = "" }
        }
    }

    /// The panel a row brings up (split out of body: the type checker gave up on one long chain).
    @ViewBuilder private func panelView(_ panel: Panel) -> some View {
        switch panel {
        case .folder: FolderPanel(dirs: model.taskDirs, cwd: $cwd)
        case .lead:
            if let options = model.taskOptions {
                ExactModelPanel(options: options, makers: model.lockOptions?.makers ?? [],
                                choice: $exactChoice,
                                effort: Binding(get: { exactTier ?? "" }, set: { exactEffort = $0 }), computer: $computer)
            } else { LeadPanel(model: model, seat: $seat, taskModel: pickedModel, effort: $effort, computer: computer) }
        case .dispatch: DispatchPanel(model: model, allow: $allow)
        case .lock: LockPanel(model: model, seat: $seat, locked: $locked, exactMaker: exactModel?.maker)
        case .computer:
            if let options = model.taskOptions {
                ExactComputerPanel(options: options, choice: exactModel?.choice ?? "", effort: exactTier, computer: $computer)
            } else { ComputerPanel(model: model, computer: $computer, stay: model.hereOnly(requestSeat)) }
        }
    }

    /// What New task's model × computer table depends on: asked again when any of it changes.
    private var optionsKey: String { [cwd, String(images.ready.count), String(locked), exactChoice].joined(separator: "|") }

    private func refreshOptions() async {
        let maker: String? = locked ? (exactModel?.maker ?? model.seatMaker(seat)?.maker) : nil
        await model.loadTaskOptions(cwd: cwd, attachments: !images.ready.isEmpty, privateWork: locked, lockMaker: maker)
        guard let options = model.taskOptions,
              let current = options.models.first(where: { $0.choice == exactChoice }) ?? options.models.first else { return }
        exactChoice = current.choice
        exactEffort = options.effort(current.choice, exactEffort.isEmpty ? nil : exactEffort, computer) ?? ""
    }

    /// What to do: a roomy field that grows with the words, the pictures under it, and a way to add more, all in
    /// one card (: the form's rows cut the field into three).
    private var promptCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            TextField(L.newTask.prompt, text: Binding(get: { prompt }, set: { prompt = $0 }), axis: .vertical)
                .font(.geist(17)).foregroundStyle(Palette.ink)
                .lineLimit(6...16)
                .focused($focus, equals: .prompt)
                .frame(maxWidth: .infinity, alignment: .topLeading)
            ForEach(images.images) { image in
                if case let .failed(reason) = image.state { Text(verbatim: reason).font(.geist(12)).foregroundStyle(Palette.danger) }
            }
            if !images.images.isEmpty { DraftStrip(images: images.images) { images.remove($0) } }
            HStack(spacing: 8) {
                PhotoPickButton(limit: max(1, ImagePrep.maxCount - images.images.count), onPick: { loaders in loaders.forEach { images.add($0) } }) {
                    Label(L.newTask.addImages, systemImage: "photo").font(.geist(14)).foregroundStyle(Palette.ink2)
                        .padding(.horizontal, 12).frame(minHeight: 36)
                        .overlay(RoundedRectangle(cornerRadius: Metrics.controlRadius, style: .continuous).strokeBorder(Palette.buttonLine, lineWidth: 1))
                        .hitArea(width: 60, height: 36)
                }
                .disabled(images.images.count >= ImagePrep.maxCount)
                Spacer(minLength: 0)
                if !prompt.isEmpty {
                    Button(L.newTask.clear) { prompt = "" }.font(.geist(14)).foregroundStyle(Palette.ink2).frame(minHeight: 36)
                }
            }
        }
        .padding(14)
        .background(Palette.card, in: RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous).strokeBorder(focus == .prompt ? Palette.accentLine : Palette.line, lineWidth: 1))
        .contentShape(Rectangle())
        .onTapGesture { focus = .prompt }
    }

    /// Where the task works, who leads it at what tier ("Opus · medium"), who it can dispatch to: three rows in one
    /// card under the box, each naming what the task gets and bringing up its panel (老板 「我现在还是
    /// 觉得看着不太舒服」,; three side by side cut the seat short,「这三项改成列表吧，一行展示不全」).
    private var buttons: some View {
        VStack(spacing: 0) {
            row(L.newTask.folder, value: folderValue, panel: .folder, truncation: .head)
            if model.taskOptions != nil || !model.seats.isEmpty {
                rule
                row(L.newTask.seat, value: exactModel.map { $0.label + (exactTier.map { " · " + $0 } ?? "") } ?? model.leadSummary(seat: seat, effort: effort, model: currentModel), panel: .lead)
            }
            if !locked, model.offersDelegationAndLock {
                rule
                row(L.newTask.dispatch, value: model.dispatchSummary(allow), panel: .dispatch)
            }
            if model.lockOptions != nil, model.offersDelegationAndLock {
                rule
                row(L.newTask.lock, value: model.lockSummary(locked: locked, seat: seat), panel: .lock)
            }
            // Only with another computer to pick: with this one alone there is nothing to choose.
            if model.taskOptions != nil || !model.computers.isEmpty || !computer.isEmpty {
                rule
                row(L.newTask.computer, value: model.computerSummary(computer), panel: .computer)
            }
        }
        .background(Palette.card)
        .clipShape(RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous).strokeBorder(Palette.line, lineWidth: 1))
    }

    /// One of them: the name on the left, what the task gets on the right, the value under the name at the largest
    /// text sizes; the keyboard goes first, the panel taking the bottom half.
    private func row(_ name: String, value: String, panel: Panel, truncation: Text.TruncationMode = .tail) -> some View {
        let big = size.isAccessibilitySize
        return Button {
            focus = nil
            self.panel = panel
        } label: {
            HStack(spacing: 8) {
                if big {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: name).foregroundStyle(Palette.ink)
                        Text(verbatim: value).foregroundStyle(Palette.ink2).lineLimit(3).truncationMode(truncation)
                    }
                    Spacer(minLength: 8)
                } else {
                    Text(verbatim: name).foregroundStyle(Palette.ink)
                    Spacer(minLength: 8)
                    Text(verbatim: value).foregroundStyle(Palette.ink2).lineLimit(1).truncationMode(truncation)
                }
                Image(systemName: "chevron.up.chevron.down").font(.geist(12)).foregroundStyle(Palette.ink2)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, 14).padding(.vertical, big ? 10 : 0).frame(minHeight: 50)
            .contentShape(Rectangle())
        }
        .buttonStyle(RowButtonStyle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(name).accessibilityValue(value)
        .accessibilityAddTraits(.isButton)
    }

    private var rule: some View { Rectangle().fill(Palette.line).frame(height: 1).padding(.leading, 14) }

    private var folderValue: String {
        let path = cwd.trimmingCharacters(in: .whitespacesAndNewlines)
        return path.isEmpty ? L.seats.defaultValue : Self.shortPath(path)
    }

    /// How long Task  started shows.
    static let startedShown: Duration = .seconds(3)

    /// Task  started, just above Start task; a tap opens the task.
    @ViewBuilder private var startedToast: some View {
        if let id = started {
            Button {
                started = nil
                onOpen(id)
            } label: {
                HStack(spacing: 8) {
                    Text(verbatim: L.newTask.started(id)).foregroundStyle(Palette.ink)
                    Text(L.common.open).font(.geist(14, .semibold)).foregroundStyle(Palette.inkStrong)
                }
                .font(.geist(14))
                .padding(.horizontal, 16).frame(minHeight: 44)
                .background(RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous).fill(Palette.card))
                .overlay(RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous).strokeBorder(Palette.line, lineWidth: 1))
            }
            .buttonStyle(.plain)
            .padding(.top, 8)
            .transition(.opacity)
            .accessibilityHint(L.newTask.opensTask)
        }
    }

    /// "Default · medium": Default and what it comes to, when that is known.
    static func defaulted(_ value: String?) -> String { value.map { L.newTask.defaultName($0) } ?? L.seats.defaultValue }

    /// A seat and its own tier, "Opus 5.5 · medium", as the Mac's menus name it.
    static func withEffort(_ seat: Seat) -> String {
        guard let effort = seat.effort, !effort.isEmpty else { return seat.label }
        return "\(seat.label) · \(SeatEffort.label(effort))"
    }

    /// The Mac's home folder as ~, as its folder menu writes it.
    static func shortPath(_ path: String) -> String {
        guard let match = path.firstMatch(of: /^\/Users\/[^\/]+/) else { return path }
        let rest = path[match.range.upperBound...]
        return rest.isEmpty ? "~" : "~" + rest
    }

    /// The picked model and its tier on the request, and the seat it runs on named: heya leads a task that names a
    /// model but no seat with none, so Default names the main chat's (as the Mac's withTaskModel).
    /// The seat's own model at its own tier is no pick, as on the Mac: Default then still leaves the seat to heya.
    private func withModel(_ picked: ModelOption, _ request: inout CreateTaskRequest) {
        guard let lead = model.leadSeat(seat) else { return }
        let tier = picked.efforts.contains(effort) ? effort : model.defaultEffort(forLead: seat, model: picked.id)
        if picked.id == lead.model, tier == lead.effort { return }
        request.seat = lead.name
        request.model = picked.id
        request.effort = tier
    }

    /// The seat the start names (submit): the one picked, for Default with a model picked the Main chat's; nil for
    /// Default as it is, which another computer runs on its own.
    private var requestSeat: String? {
        if !seat.isEmpty { return seat }
        return currentModel.isEmpty ? nil : model.leadSeat(seat)?.name
    }

    /// The model picked while the task still goes with the seat it was picked for; "" for the seat's own.
    private var currentModel: String { model.leadSeat(seat)?.name == taskModelSeat ? taskModel : "" }

    /// The panel's pick, tied to the seat it is made on.
    private var pickedModel: Binding<String> {
        Binding(get: { currentModel }, set: { picked in
            taskModel = picked
            taskModelSeat = picked.isEmpty ? "" : model.leadSeat(seat)?.name ?? ""
        })
    }

    private var valid: Bool {
        !model.creatingTask && !images.preparing
            && !prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private func submit(meteredOk: Bool = false) async {
        if model.taskOptions != nil {
            guard let cell = exactCell, cell.state != "blocked", !computer.isEmpty || cell.state == "ready" else {
                model.taskError = exactCell?.note ?? L.newTask.computerModelHere; return
            }
            if cell.state == "metered-consent" && !meteredOk { meteredPending = true; return }
        }
        // The keyboard goes as Start task is tapped: set back to nil only after the form, disabled while the task
        // starts, came back, the field had taken the focus again and the keyboard stayed up (老板 「聊完停在这个
        // 页面不用再激活输入框」).
        focus = nil
        var request = CreateTaskRequest(prompt: prompt,
                                        cwd: cwd.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : cwd)
        let picked = model.taskModel(forLead: seat, model: currentModel)
        if locked {
            // A locked task keeps to the selected seat's maker alone, led from that seat (as the Mac's lockRequest),
            // on the model picked for it.
            if let maker = model.seatMaker(seat) {
                request.lock = TaskLock(makers: [maker.maker])
                request.seat = seat
                request.effort = model.efforts(forLead: seat).contains(effort) ? effort : nil
                if let picked { withModel(picked, &request) }
            }
        } else if !model.seats.isEmpty {
            request.seat = seat.isEmpty ? nil : seat
            request.effort = model.efforts(forLead: seat).contains(effort) ? effort : nil
            request.allow = TaskSeatAllow.picked(allow)
            if let picked { withModel(picked, &request) }
        }
        if let exactModel {
            if locked, let maker = exactModel.maker { request.lock = TaskLock(makers: [maker]) }
            request.selection = TaskSelection(model: exactModel.selection, effort: exactTier)
            request.meteredOk = meteredOk ? true : nil
            request.seat = nil; request.model = nil; request.effort = nil
        }
        if !computer.isEmpty { request.computer = computer }
        if autopilot && !locked && (computer.isEmpty || computer == "local") {
            request.autopilot = true
            request.computer = "local"
        }
        if let id = await model.createTask(request, images: images.ready) {
            autopilot = false
            if !locked, !model.seats.isEmpty {
                savedSeat = seat
                savedEffort = effort
                savedModel = picked?.id ?? ""
                savedModelSeat = picked == nil ? "" : taskModelSeat
            }
            prompt = ""
            cwd = ""
            allow = [:]
            locked = false
            computer = ""
            images.clear()
            // The form stays for the next one.
            started = id
            Task {
                try? await Task.sleep(for: Self.startedShown)
                if started == id { started = nil }
            }
        }
    }
}
