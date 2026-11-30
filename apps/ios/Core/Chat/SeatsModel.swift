import Foundation
import Observation

@MainActor
@Observable
final class SeatsModel {
    private(set) var taskOptions: TaskOptions?
    /// New task's table asked without its draft, for a task another computer runs exactly: that task has
    /// no attachments or folder in the New task form, and its menu must not follow what is typed there.
    private(set) var taskSelectionOptions: TaskOptions?
    private var optionsGeneration = 0
    private var selectionGeneration = 0
    func loadTaskOptions(cwd: String = "", attachments: Bool = false, privateWork: Bool = false, lockMaker: String? = nil) async {
        optionsGeneration += 1
        let generation = optionsGeneration
        // No table (an older heya, or no model directory: 404) or no models brings back the old seat menu; any other
        // failure is passing, and the last table stays so the menus do not flip back and forth.
        let result: TaskOptions?
        do { result = try await client.taskOptions(cwd: cwd, attachments: attachments, privateWork: privateWork, lockMaker: lockMaker) }
        catch APIError.http(status: 404, _, _) { result = nil }
        catch { return }
        guard generation == optionsGeneration else { return }
        taskOptions = result?.models.isEmpty == false ? result : nil
    }
    func loadTaskSelectionOptions() async {
        selectionGeneration += 1
        let generation = selectionGeneration
        let result: TaskOptions?
        do { result = try await client.taskOptions() }
        catch APIError.http(status: 404, _, _) { result = nil }
        catch { return }
        guard generation == selectionGeneration else { return }
        taskSelectionOptions = result?.models.isEmpty == false ? result : nil
    }

    private(set) var seats: [Seat] = []
    /// The exact name a quiet source names its model row with. A catalog lists seats as
    /// `agent/account:model@effort`, the same keys `/api/seats` returns; there is deliberately no
    /// fuzzy fallback, so a row that does not match stays visible to the caller (and is tested).
    func seat(named name: String) -> Seat? { seats.first { $0.name == name } }
    private(set) var main: MainSeat?
    private(set) var roles = SeatRoles()
    /// The models each seat can run and their tiers; nil until read, or from a server without them.
    private(set) var models: SeatModelCatalog?
    /// True on a friend's Mac, its seats ordered from its accounts rather than a seat table (`recommended`).
    private(set) var seatsFromAccounts = false
    private(set) var localStates: [String: String] = [:]
    /// What each seat is doing (the home page), by seat name; empty until fetched or on a server without it.
    private(set) var statuses: [String: SeatStatus] = [:]
    /// Public dispatch activity from the latest seat status.
    private(set) var dispatches: [SeatDispatch] = []
    /// aiw's dispatch switch on the Mac; nil until read, or from a server that does not say.
    private(set) var dispatch: DispatchState?
    /// Claude's and Codex's weekly quota, read with the status; empty until read or from a server without it.
    private(set) var quota: [QuotaAccount] = []
    /// The status could not be fetched last time.
    private(set) var statusFailed = false
    private(set) var syncedAt: Date?
    /// Seats being switched on or off right now.
    private(set) var switching: Set<String> = []
    /// The dispatch switch is on its way.
    private(set) var switchingDispatch = false
    /// Why the last switch did not happen; nil after one that did.
    private var switchErrorText: DeferredText?
    var switchError: String? {
        get { switchErrorText?.value }
        set { switchErrorText = newValue.map { DeferredText(verbatim: $0) } }
    }
    private(set) var creatingTask = false
    /// Folders tasks worked in on the Mac, the one used last first; empty until read or from a server without them.
    private(set) var taskDirs: [String] = []
    /// What a task may be locked to; nil until read, or from a server without it.
    private(set) var lockOptions: TaskLockOptions?
    private let taskImages = TaskImages()
    private var imageRequest: CreateTaskRequest?
    private var messageText: DeferredText?
    var message: String? {
        get { messageText?.value }
        set { messageText = newValue.map { DeferredText(verbatim: $0) } }
    }
    private var taskErrorText: DeferredText?
    var taskError: String? {
        get { taskErrorText?.value }
        set { taskErrorText = newValue.map { DeferredText(verbatim: $0) } }
    }
    @ObservationIgnored private let client: APIClient
    private(set) var loading = false

    init(client: APIClient) { self.client = client }

    func load() async {
        guard !loading else { return }
        loading = true
        defer { loading = false }
        do {
            let result = try await client.seats()
            seats = result.seats
            main = result.main
            roles = result.roles
            models = result.models
            seatsFromAccounts = result.recommended != nil
            message = nil
        } catch { messageText = DeferredText((error as? APIError)?.userMessage ?? L.seats.loadFailed) }
    }

    /// Only the newest status request applies: an older answer arriving late (a poll that crossed a switch) is dropped.
    @ObservationIgnored private var statusGeneration = 0

    func loadStatus() async {
        statusGeneration += 1
        let generation = statusGeneration
        do {
            let result = try await client.seatStatus()
            guard generation == statusGeneration else { return }
            statuses = Dictionary(result.seats.map { ($0.name, $0) }, uniquingKeysWith: { first, _ in first })
            dispatches = result.dispatches
            dispatch = result.dispatch
            quota = result.quota
            statusFailed = false
            syncedAt = Date()
        } catch is CancellationError {
        } catch let error as APIError where error.status == 404 {
            guard generation == statusGeneration else { return }
            // A server from before the home page: seats show without a state.
            statuses = [:]
            dispatches = []
            dispatch = nil
            quota = []
            statusFailed = false
        } catch { if generation == statusGeneration { statusFailed = true } }
    }

    func loadLocalStatus() async {
        localStates = [:]
        do {
            let result = try await client.localSeatStatus()
            for entry in result.seats { localStates[entry.name] = entry.state }
        } catch {
            for seat in seats where seat.local { localStates[seat.name] = "unreachable" }
        }
    }

    /// Uses the chat's durable sending queue. Never applies an effort to the old seat during a switch.
    @discardableResult
    func selectMain(seat name: String, effort: String?, chat: ChatModel) -> Bool {
        guard seats.contains(where: { $0.name == name && $0.canMain }) else { return false }
        if name != main?.seat {
            chat.sendSeatCommand(name)
            return true
        }
        if let effort, SeatEffort.values.contains(effort), effort != main?.effort {
            chat.sendEffortCommand(effort)
            return true
        }
        return false
    }

    /// Switches a seat on or off (the owner's own setting, no approval), then reads the states again.
    func setDisabled(_ name: String, _ disabled: Bool) async {
        guard !switching.contains(name) else { return }
        switching.insert(name)
        switchError = nil
        defer { switching.remove(name) }
        do {
            _ = try await client.setSeatDisabled(name, disabled: disabled)
        } catch {
            let label = seats.first(where: { $0.name == name })?.shortName ?? name
            let reason = DeferredText((error as? APIError)?.code.map(Self.switchErrorMessage) ?? (error as? APIError)?.userMessage ?? L.seats.retry)
            switchErrorText = DeferredText(L.seats.switchFailed(label, disabled: disabled, reason: reason.value))
        }
        await loadStatus()
    }

    /// Turns dispatch off for `span`, or back on with `off` false (`aiw off` / `aiw on` on the Mac; the owner's own
    /// setting, no approval), then reads the states again.
    func setDispatch(off: Bool, span: DispatchSpan = .midnight) async {
        guard !switchingDispatch else { return }
        switchingDispatch = true
        switchError = nil
        defer { switchingDispatch = false }
        do {
            let state = try await client.setDispatch(off: off, span: span)
            // A poll that left before the switch must not bring the old state back.
            statusGeneration += 1
            dispatch = state
        } catch {
            let reason = DeferredText((error as? APIError)?.code.map(Self.switchErrorMessage) ?? (error as? APIError)?.userMessage ?? L.seats.retry)
            switchErrorText = DeferredText(L.seats.dispatchFailed(off: off, reason: reason.value))
        }
        await loadStatus()
    }

    static func switchErrorMessage(_ code: String) -> String {
        switch code {
        case "seat": return L.seats.missing
        case "seat-switch": return L.seats.notSwitchable
        case "aiw-config": return L.seats.configFailed
        case "aiw-state": return L.seats.stateFailed
        default: return L.seats.retryCode(code)
        }
    }

    // MARK: What the settings decide

    /// The owner switched this seat off.
    func isOff(_ name: String) -> Bool { statuses[name]?.disabled == true }

    /// What heya gives a role a new task leaves alone (`defaultTaskAllow` on the Mac): the first seat in the role's
    /// dispatch order that is on; none while dispatch is off.
    func defaultSeat(for role: SeatRole) -> String? {
        if dispatch?.off == true { return nil }
        return roles[role].first { name in !isOff(name) && seats.contains { $0.name == name } }
    }

    /// The seats a new task's panel lists for a role: those aiw dispatches to (they have a switch) and the role's own
    /// order. The ones switched off stay listed, greyed out at the bottom, so a seat does not seem to have gone (    ///); `kept` stays listed too.
    func allowOptions(for role: SeatRole, keeping kept: String = "") -> [Seat] {
        var dispatchable = Set(seats.filter { statuses[$0.name]?.switchable == true }.map(\.name))
        // Before the states are read, or when heya cannot read aiw's config: all but Claude Code's, as the Mac App does.
        if dispatchable.isEmpty { dispatchable = Set(seats.filter { $0.adapter != "claude" }.map(\.name)) }
        dispatchable.formUnion(roles[role])
        return seats.filter { $0.name == kept || dispatchable.contains($0.name) }
    }

    /// The seats a new task's Seat panel lists: all that can lead, the ones switched off greyed out there.
    var leadOptions: [Seat] { seats.filter(\.canLead) }

    /// The seats a new task can be led by, without the ones switched off (heya refuses them); `kept` stays listed.
    func leadSeats(keeping kept: String = "") -> [Seat] {
        seats.filter { $0.canLead && ($0.name == kept || !isOff($0.name)) }
    }

    /// Task details keep their current direct connection even when new tasks prefer CLI.
    func taskLeadSeats(keeping kept: String) -> [Seat] {
        var result = leadSeats(keeping: kept)
        let account = kept.split(separator: ":", maxSplits: 1).first.map(String.init)
        for seat in seats where seat.adapter == "native-api" {
            let sameAccount = kept.contains(":") && seat.name.split(separator: ":", maxSplits: 1).first.map(String.init) == account
            if (seat.name == kept || sameAccount), !result.contains(where: { $0.name == seat.name }) { result.append(seat) }
        }
        return result
    }

    /// A new task's leader: the main chat's seat when it can lead and is on, else the first that can.
    var defaultLeadSeat: String? {
        let lead = leadSeats()
        return lead.first { $0.name == main?.seat }?.name ?? lead.first?.name
    }

    /// Where a new task's leader starts: the one picked for the last task (`saved`) while it can still lead and is
    /// on, "" when that was Default, else `defaultLeadSeat`.
    func startingLeadSeat(saved: String?) -> String {
        if let saved, saved.isEmpty || leadSeats().contains(where: { $0.name == saved }) { return saved }
        return defaultLeadSeat ?? ""
    }

    // MARK: What Default means in a new task's menus

    /// The seat a task started on Default is led from, as heya's `withMainSeat` picks it: the main chat's seat while it
    /// can lead, takes private work and is on; nil: the task goes with no seat.
    var defaultTaskLead: Seat? {
        guard let name = main?.seat, let seat = seats.first(where: { $0.name == name }),
              seat.canLead, seat.private, !isOff(name) else { return nil }
        return seat
    }

    private func lead(_ name: String) -> Seat? { name.isEmpty ? defaultTaskLead : seats.first { $0.name == name } }

    /// The model a seat runs on now, as heya lists it for that seat.
    private func option(_ seat: Seat) -> ModelOption? {
        guard let options = models?.seats[seat.name] else { return nil }
        return options.first { $0.id == seat.model } ?? (options.count == 1 ? options.first : nil)
    }

    /// The tiers a task led by `name` ("" for Default) can take, in heya's order: its model's; none for a model without
    /// tiers (a local one); all of Claude Code's with no seat, or when heya does not say (an older server).
    func efforts(forLead name: String, model: String = "") -> [String] {
        if let picked = taskModel(forLead: name, model: model) { return picked.efforts }
        guard let seat = lead(name), let option = option(seat) else { return SeatEffort.values }
        return option.efforts
    }

    /// The tier a task led by `name` ("" for Default) runs at when Effort is left on Default: the seat's own, else its
    /// model's default; nil when heya does not say (Claude Code's own setting then).
    func defaultEffort(forLead name: String, model: String = "") -> String? {
        guard let seat = lead(name) else { return nil }
        if let picked = taskModel(forLead: name, model: model) {
            // As the Mac's effortFor: the seat's own tier when the model takes it, else the model's default, else its first.
            if let effort = seat.effort, picked.efforts.contains(effort) { return effort }
            return picked.defaultEffort.flatMap { picked.efforts.contains($0) ? $0 : nil } ?? picked.efforts.first
        }
        if let effort = seat.effort, !effort.isEmpty { return effort }
        return option(seat)?.defaultEffort
    }

    // MARK: This task's own model (as the Mac's Model chip:)

    /// The seat a task led by `name` ("" for Default) runs on: the one picked, or for Default the main chat's.
    func leadSeat(_ name: String) -> Seat? { lead(name) }

    /// The models a task led by `name` can run on for itself, the seat keeping its own: Claude Code's and Codex's seats
    /// only (a local or aiw seat has its model fixed), and only models that say their tiers, since a task that names a
    /// model runs on a tier of it (codex-sol 评审). Empty while none of them is other than the seat's own.
    func taskModels(forLead name: String) -> [ModelOption] {
        guard let seat = lead(name), !seat.local, seat.adapter == "claude" || seat.adapter == "codex" else { return [] }
        let options = (models?.seats[seat.name] ?? []).filter { !$0.efforts.isEmpty }
        return options.contains { $0.id != seat.model } ? options : []
    }

    /// The model picked for this task while the seat still offers it; nil: the seat's own.
    func taskModel(forLead name: String, model: String) -> ModelOption? {
        model.isEmpty ? nil : taskModels(forLead: name).first { $0.id == model }
    }

    /// The seat's own model as its panel names it: heya's label for it, else its id.
    func ownModelLabel(forLead name: String) -> String? {
        guard let seat = lead(name) else { return nil }
        return option(seat)?.label ?? seat.model
    }

    /// A seat's second line in the New task panels: the model it runs unless
    /// its name says so already, then its own tier — "gpt-6.1-sol · high" for "Codex · gpt-6.1-sol", "xhigh" for
    /// "Opus 5.5"; nil with neither. The model's name comes from the label, else heya's list of models, else, from an
    /// older heya that sends no list, the seat's own model id.
    func panelDetail(for seat: Seat) -> String? {
        let name = seat.shortName
        let named = { (model: String) in model.isEmpty || name.localizedCaseInsensitiveContains(model) }
        var runs: String?
        if seat.label.hasPrefix(name + " · ") {
            runs = String(seat.label.dropFirst(name.count + 3)).trimmingCharacters(in: .whitespaces)
        } else if let label = option(seat)?.label, !named(label) {
            runs = label
        } else if seat.label != name, !named(seat.label) {
            runs = seat.label
        } else if option(seat) == nil, let model = seat.model, !named(model) {
            runs = model
        }
        let parts = [runs, seat.effort.flatMap { $0.isEmpty ? nil : SeatEffort.label($0) }].compactMap { $0?.isEmpty == false ? $0 : nil }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    // MARK: The New task page's buttons

    /// The seat button: the seat a task would be led by and the tier it would run at, "Opus · medium"; a seat switched
    /// off since it was picked says so; "No seat" when Default leads from none.
    func leadSummary(seat name: String, effort: String, model: String = "") -> String {
        guard let seat = lead(name) else { return name.isEmpty ? L.seats.noSeat : name }
        let picked = taskModel(forLead: name, model: model)
        let tier = efforts(forLead: name, model: model).isEmpty ? nil
            : effort.isEmpty ? defaultEffort(forLead: name, model: model) : effort
        let off = !name.isEmpty && isOff(name) ? L.seats.off : nil
        return [seat.shortName, off, picked?.label, tier.map { SeatEffort.label($0) }].compactMap { $0 }.joined(separator: " · ")
    }

    /// The dispatch button: Default while no role is picked for this task ("Off" while dispatch is), else the picks,
    /// "Write None · Review Codex".
    func dispatchSummary(_ allow: [SeatRole: String]) -> String {
        let picks = SeatRole.allCases.compactMap { role in
            allow[role].map { L.seats.roleSelection(role.dispatchName, name: $0.isEmpty ? L.seats.none : shortName($0)) }
        }
        if picks.isEmpty { return dispatch?.off == true ? L.seats.off : L.seats.defaultValue }
        return picks.joined(separator: " · ")
    }

    /// The maker (vendor) and its label a seat belongs to, from the lock options; nil with no seat, no options, or a
    /// seat outside any maker (Default).
    func seatMaker(_ name: String) -> (maker: String, label: String)? {
        guard let options = lockOptions else { return nil }
        for choice in options.makers where choice.lead.contains(name) || choice.dispatch.contains(name) {
            return (choice.maker, choice.label)
        }
        return nil
    }

    /// The Lock row's value: "Off" when not locked, else the selected seat's maker's label ("DeepSeek").
    /// Whether New task offers Delegation and the lock: only with a seat table, the owner's set-up. A friend's Mac (no
    /// seats, or seats from its accounts) leaves both to the default split, as a task does when they are left alone.
    var offersDelegationAndLock: Bool { !seats.isEmpty && !seatsFromAccounts }

    func lockSummary(locked: Bool, seat name: String) -> String {
        guard locked, let (_, label) = seatMaker(name) else { return L.seats.off }
        return label
    }

    /// A role's row in the dispatch panel: this task's pick (a seat switched off since says so), or Default and the
    /// seat it comes to.
    func dispatchValue(for role: SeatRole, _ allow: [SeatRole: String]) -> String {
        if let picked = allow[role] { return picked.isEmpty ? L.seats.none : isOff(picked) ? L.seats.offValue(shortName(picked)) : shortName(picked) }
        return L.seats.defaultName(defaultSeat(for: role).map(shortName) ?? L.seats.none)
    }

    /// What Default gives a role, in its list: none while dispatch is off, else the seat heya picks from Seats.
    func dispatchDefaultLine(for role: SeatRole) -> String {
        if dispatch?.off == true { return L.seats.dispatchOffNone }
        let label = defaultSeat(for: role).map { name in seats.first { $0.name == name }?.label ?? name }
        return L.seats.followsSeats(label ?? L.seats.none)
    }

    private func shortName(_ name: String) -> String { seats.first { $0.name == name }?.shortName ?? name }

    /// The seats the owner can switch here: aiw lists them.
    var switchableSeats: [Seat] { seats.filter { statuses[$0.name]?.switchable == true } }

    /// Where a seat stands in the dispatch orders, as "写代码第 1 · 评审第 2"; nil when in none.
    func places(_ name: String) -> String? {
        let parts = SeatRole.allCases.compactMap { role in roles[role].firstIndex(of: name).map { L.seats.rolePlace(role.short, position: $0 + 1) } }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    /// The settings row's second line: whether dispatch is on and how many seats are off.
    var summary: String {
        guard let dispatch else { return L.seats.summary }
        let off = seats.filter { isOff($0.name) }.count
        return ([dispatch.off ? L.seats.dispatchOff : L.seats.dispatchOn] + (off > 0 ? [L.seats.disabledCount(off)] : [])).joined(separator: " · ")
    }

    /// The new task's folder menu; a failure keeps the last list, typing still works.
    func loadTaskDirs() async {
        if let result = try? await client.taskDirs() { taskDirs = result.dirs }
    }

    /// New task's 电脑: the account's other computers heya can hand a task to, and the host's own name. A failure
    /// keeps the last list; with none, the Computer row stays off.
    private(set) var computers: [OtherComputer] = []
    private(set) var hostName: String?

    /// The seat runs only on the Mac Heya is connected to.
    func hereOnly(_ name: String?) -> Bool {
        guard let name else { return false }
        return seats.first { $0.name == name }?.hereOnly == true
    }

    /// Why New task cannot lead on the seat with this computer picked (another one, and the seat runs only here), nil
    /// when it can.
    func awayNote(_ seat: Seat, computer: String) -> String? {
        guard !computer.isEmpty, computer != "local", seat.hereOnly == true else { return nil }
        return L.newTask.modelHereOnly(hostName ?? L.newTask.computerHost)
    }
    /// Every computer's name seen, so a pick that left the list since still reads as itself: it is sent as picked and
    /// heya refuses the start, never Auto in its place.
    private var computerNames: [String: String] = [:]
    func loadComputers() async {
        guard let result = try? await client.computers() else { return }
        computers = result.computers.filter { $0.mode == "peer" }
        for computer in computers { computerNames[computer.id] = computer.name }
        hostName = result.me?.name
    }

    /// "Auto", the host's name, or the other computer's, for the row.
    func computerSummary(_ pick: String) -> String {
        if pick.isEmpty { return L.newTask.computerAuto }
        if pick == "local" { return hostName ?? L.newTask.computerHost }
        return computers.first { $0.id == pick }?.name ?? computerNames[pick] ?? pick
    }

    /// What a task may be locked to; a failure keeps the last list (a server without it leaves the Lock row off).
    func loadLockOptions() async {
        if let result = try? await client.taskLockOptions() { lockOptions = result }
    }

    /// The new task's number, or nil when it did not start (`taskError` says why).
    func createTask(_ request: CreateTaskRequest, images: [PreparedImage] = []) async -> Int? {
        guard !creatingTask else { return nil }
        creatingTask = true
        taskError = nil
        defer { creatingTask = false }
        do {
            let uploads = taskImages
            if imageRequest != request || uploads.images != images {
                uploads.set(images)
                imageRequest = request
            }
            var body = request
            while true {
                do {
                    if !images.isEmpty { body.attachments = try await uploads.upload(client: client) }
                    let created = try await client.createTask(body)
                    imageRequest = nil
                    uploads.set([])
                    return created.id
                } catch { if !uploads.resetAfterConflict(error) { throw error } }
            }
        }
        catch {
            if let api = error as? APIError, let code = api.code { taskErrorText = DeferredText(Self.taskErrorMessage(code)) }
            else { taskErrorText = DeferredText((error as? APIError)?.userMessage ?? L.seats.createFailed) }
            return nil
        }
    }

    static func taskErrorMessage(_ code: String) -> String {
        switch code {
        case "title": return L.seats.invalidTitle
        case "prompt": return L.seats.invalidPrompt
        case "cwd": return L.seats.missingDirectory
        case "cwd-private": return L.seats.privateDirectory
        case "seat": return L.seats.missing
        case "seat-lead": return L.seats.cannotLead
        case "seat-disabled": return L.seats.disabled
        case "allow": return L.seats.invalidAllow
        case "seat-kind-conflict": return L.seats.kindConflict
        case "lock": return L.seats.invalidLock
        case "lock-seat": return L.seats.lockNoLead
        case "lock-owner": return L.seats.lockOwner
        default: return L.newTask.computerError(code) ?? L.seats.createError(code)
        }
    }
}
