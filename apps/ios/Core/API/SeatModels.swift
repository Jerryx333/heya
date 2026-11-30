import Foundation

struct Seat: Codable, Equatable, Identifiable {
    var identity: String? = nil
    let name: String
    let label: String
    /// A short name for cards and avatars (2026-10-27); older servers send none.
    var short: String? = nil
    let adapter: String
    let model: String?
    let effort: String?
    let cost: String
    let `private`: Bool
    let canMain: Bool
    let canLead: Bool
    let local: Bool
    /// Runs only on the Mac Heya is connected to, not on another of the owner's; older servers send none.
    var hereOnly: Bool? = nil
    /// How its account bills: subscription, free, credits or metered; older servers send none.
    var billing: String? = nil
    var id: String { name }
    /// Billed by use: the switch menu marks it 按量 and asks first.
    var metered: Bool { billing == "metered" }

    /// The model first, followed by the account name when the label also names a runner.
    var modelLabel: String {
        guard !label.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return name }
        let parts = label.components(separatedBy: " · ")
        guard parts.count >= 3, let model = parts.last else { return label }
        return ([model] + parts.dropFirst().dropLast()).joined(separator: " · ")
    }

    /// The name on one line: the short name, else the label up to its " · model" part.
    var shortName: String {
        if let short, !short.trimmingCharacters(in: .whitespaces).isEmpty { return short }
        return label.components(separatedBy: " · ").first.flatMap { $0.isEmpty ? nil : $0 } ?? label
    }
}

struct MainSeat: Codable, Equatable {
    let seat: String
    let label: String
    let model: String?
    let effort: String?
}

struct SeatRoles: Codable, Equatable {
    var write: [String] = []
    var review: [String] = []
    var draft: [String] = []

    subscript(_ role: SeatRole) -> [String] {
        get {
            switch role { case .write: return write; case .review: return review; case .draft: return draft }
        }
        set {
            switch role { case .write: write = newValue; case .review: review = newValue; case .draft: draft = newValue }
        }
    }
}

/// Also the keys of `allow` in `POST /api/tasks`.
enum SeatRole: String, CaseIterable, Identifiable, CodingKey {
    case write, review, draft
    var id: String { rawValue }
    var title: String {
        switch self { case .write: return L.api.coding; case .review: return L.api.reviewRole; case .draft: return L.api.draftRole }
    }
    /// As the Mac's seat page and the New task page name the role.
    var dispatchName: String {
        switch self { case .write: return L.api.writeDispatch; case .review: return L.api.reviewDispatch; case .draft: return L.api.draftDispatch }
    }
    /// The role in a few words, for "写代码第 1".
    var short: String {
        switch self { case .write: return L.api.coding; case .review: return L.api.reviewShort; case .draft: return L.api.draftShort }
    }
}

struct SeatsResponse: Codable, Equatable {
    let seats: [Seat]
    let main: MainSeat?
    let roles: SeatRoles
    /// The models each seat can run and their tiers; nil from a server without them.
    var models: SeatModelCatalog? = nil
    /// A friend's Mac's recommended order: there the seats come from its accounts, not a seat table; nil on
    /// the owner's and from older servers.
    var recommended: SeatRoles? = nil

    enum CodingKeys: String, CodingKey { case seats, main, roles, models, recommended }
}

extension SeatsResponse {
    /// `models` never fails the seats: a shape this app cannot read is left out.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        seats = try c.decode([Seat].self, forKey: .seats)
        main = try c.decodeIfPresent(MainSeat.self, forKey: .main)
        roles = try c.decode(SeatRoles.self, forKey: .roles)
        models = c.lenient(SeatModelCatalog.self, .models)
        recommended = c.lenient(SeatRoles.self, .recommended)
    }
}

/// A model a seat can run and the tiers it takes (`ModelOption` in `GET /api/seats`); `efforts` is empty for a model
/// without tiers (a local one, aiw's).
struct ModelOption: Codable, Equatable {
    let id: String
    let label: String
    let efforts: [String]
    let defaultEffort: String?

    init(id: String, label: String, efforts: [String], defaultEffort: String? = nil) {
        self.id = id
        self.label = label
        self.efforts = efforts
        self.defaultEffort = defaultEffort
    }

    enum CodingKeys: String, CodingKey { case id, label, efforts, defaultEffort }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        guard let id = c.lenient(String.self, .id) else {
            throw DecodingError.dataCorruptedError(forKey: .id, in: c, debugDescription: "model without id")
        }
        self.id = id
        label = c.lenient(String.self, .label) ?? id
        efforts = c.lenient([String].self, .efforts) ?? []
        defaultEffort = c.lenient(String.self, .defaultEffort)
    }
}

/// `models` in `GET /api/seats`, by seat name (`models.seats`, 2026-10-30); the older lists by adapter are not read.
struct SeatModelCatalog: Codable, Equatable {
    var seats: [String: [ModelOption]] = [:]

    init(seats: [String: [ModelOption]] = [:]) { self.seats = seats }

    enum CodingKeys: String, CodingKey { case seats }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let lists = c.lenient([String: [Lossy<ModelOption>]].self, .seats) ?? [:]
        seats = lists.mapValues { $0.compactMap(\.value) }
    }
}

struct LocalSeatStatus: Codable, Equatable {
    struct Entry: Codable, Equatable { let name: String; let state: String }
    let seats: [Entry]
}

/// Only the roles the owner picked for this one task, each a seat or “不用” (sent as null). heya gives a role left out
/// its own default when the task starts: the first seat in that role's dispatch order that is on, none while dispatch
/// is off — so what the owner did not touch follows the Mac's settings.
struct TaskSeatAllow: Encodable, Equatable {
    /// A seat's name, or "" for “不用”.
    var picks: [SeatRole: String]

    /// nil when nothing was picked: the request then leaves `allow` out.
    static func picked(_ picks: [SeatRole: String]) -> TaskSeatAllow? {
        picks.isEmpty ? nil : TaskSeatAllow(picks: picks)
    }

    func encode(to encoder: Encoder) throws {
        var box = encoder.container(keyedBy: SeatRole.self)
        for role in SeatRole.allCases {
            guard let seat = picks[role] else { continue }
            if seat.isEmpty { try box.encodeNil(forKey: role) } else { try box.encode(seat, forKey: role) }
        }
    }
}

struct CreateTaskRequest: Encodable, Equatable {
    var autopilot: Bool? = nil
    var selection: TaskSelection? = nil
    var meteredOk: Bool? = nil
    // Left out: heya names the task from its prompt.
    var title: String? = nil
    var prompt: String
    var attachments: [String]? = nil
    var cwd: String? = nil
    var seat: String? = nil
    var allow: TaskSeatAllow? = nil
    var model: String? = nil
    var effort: String? = nil
    /// A locked task's makers; nil for an ordinary task.
    var lock: TaskLock? = nil
    /// New task's 电脑: nil lets heya place it, "local" the Mac Heya talks to, else another computer's id.
    var computer: String? = nil
}

/// `GET /api/computers`: the account's other computers; `self` names the Mac Heya talks to.
struct ComputersResponse: Decodable, Equatable {
    let computers: [OtherComputer]
    let me: Me?
    struct Me: Decodable, Equatable { let name: String }
    enum CodingKeys: String, CodingKey { case computers; case me = "self" }
}

/// One of them, with what New task's 电脑 says of it: no reading is offline, every slot taken is full.
struct OtherComputer: Decodable, Equatable, Identifiable {
    let id: String
    let name: String
    let mode: String
    var compatibility: String?
    let reading: Reading?
    struct Reading: Decodable, Equatable { let status: Status }
    struct Status: Decodable, Equatable { let capacity: Int?; let running: Int }
    enum State: Equatable { case online, offline, full }
    var state: State {
        guard let status = reading?.status else { return .offline }
        if let capacity = status.capacity, status.running >= capacity { return .full }
        return .online
    }
}

/// A locked task's makers: `lock` in `POST /api/tasks`.
struct TaskLock: Codable, Equatable { let makers: [String] }

/// One maker heya offers for a lock: its seats, the lead ones (a task can be led from them) apart from those heya
/// dispatches to.
struct TaskLockChoice: Codable, Equatable {
    let maker: String
    let label: String
    let lead: [String]
    let dispatch: [String]
}

/// `GET /api/tasks/lock`: what a task may be locked to, and what a lock cannot stop.
struct TaskLockOptions: Codable, Equatable {
    let makers: [TaskLockChoice]
    let notice: [String]
}
struct CreateTaskResponse: Codable, Equatable { let id: Int }
struct TaskDirsResponse: Codable, Equatable { let dirs: [String] }

enum SeatEffort {
    static let values = ["low", "medium", "high", "xhigh", "max"]
    /// Tiers light to heavy; one not in values keeps its place after them.
    static func ordered(_ tiers: [String]) -> [String?] {
        let rank = { (t: String) in values.firstIndex(of: t) ?? values.count }
        return tiers.enumerated().sorted { (rank($0.element), $0.offset) < (rank($1.element), $1.offset) }.map { $0.element }
    }
    static func label(_ value: String?) -> String {
        switch value {
        case "low": return L.api.low
        case "medium": return L.api.medium
        case "high": return L.api.high
        case "xhigh": return L.api.xhigh
        case "max": return L.api.max
        case "ultra": return L.account.ultra
        case nil: return L.api.defaultValue
        default: return value ?? L.api.defaultValue
        }
    }
}

/// One seat in `GET /api/seats/status`. Unknown states read as idle; missing numbers as none.
struct SeatStatus: Decodable, Equatable {
    enum State: Equatable {
        case working
        case idle
        case error
        case paused

        init(raw: String) {
            switch raw {
            case "working": self = .working
            case "error": self = .error
            case "paused": self = .paused
            default: self = .idle
            }
        }
    }

    let name: String
    let state: State
    /// Jobs on this seat now: the main session's turn, tasks it leads, aiw dispatches.
    let working: Int
    /// A short label for the last failure in a day ("503", "超时"), nil when the last job went fine.
    let error: String?
    /// When paused: when it resumes (nil: until someone turns it back on).
    let until: Int64?
    /// The owner switched it off: nothing is dispatched to it. Missing (an older server): on.
    let disabled: Bool
    /// The owner can switch it on or off (`PUT /api/seats/disabled`).
    let switchable: Bool

    init(name: String, state: State, working: Int = 0, error: String? = nil, until: Int64? = nil, disabled: Bool = false, switchable: Bool = false) {
        self.name = name
        self.state = state
        self.working = working
        self.error = error
        self.until = until
        self.disabled = disabled
        self.switchable = switchable
    }

    enum CodingKeys: String, CodingKey { case name, state, working, error, until, disabled, switchable }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        guard let name = c.lenient(String.self, .name) else {
            throw DecodingError.dataCorruptedError(forKey: .name, in: c, debugDescription: "seat status without name")
        }
        self.name = name
        state = State(raw: c.lenient(String.self, .state) ?? "")
        working = max(0, c.integer(.working) ?? 0)
        error = c.lenient(String.self, .error).flatMap { $0.isEmpty ? nil : $0 }
        until = c.millis(.until)
        disabled = c.lenient(Bool.self, .disabled) ?? false
        switchable = c.lenient(Bool.self, .switchable) ?? false
    }
}

/// `PUT /api/seats/disabled`: the request and the server's answer.
struct SeatSwitch: Codable, Equatable {
    let name: String
    let disabled: Bool
}

/// aiw's dispatch switch on the Mac, the same as `aiw off` / `aiw on` there: `dispatch` in `GET /api/seats/status` and
/// the answer to `PUT /api/dispatch`.
struct DispatchState: Decodable, Equatable {
    let off: Bool
    /// While off: when it comes back on by itself (ms); nil until someone turns it on.
    let until: Int64?

    init(off: Bool, until: Int64? = nil) {
        self.off = off
        self.until = off ? until : nil
    }

    enum CodingKeys: String, CodingKey { case off, until }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        guard let off = c.lenient(Bool.self, .off) else {
            throw DecodingError.dataCorruptedError(forKey: .off, in: c, debugDescription: "dispatch without off")
        }
        self.init(off: off, until: c.millis(.until))
    }
}

/// How long `PUT /api/dispatch` turns dispatch off.
enum DispatchSpan: String, CaseIterable, Identifiable, Encodable {
    case midnight, twoHours = "2h", forever
    var id: String { rawValue }
    var label: String {
        switch self { case .midnight: return L.api.untilMidnight; case .twoHours: return L.api.twoHours; case .forever: return L.api.untilEnabled }
    }

    /// Which span an off switch was set with, as the Mac App guesses it: no end is forever, an end at 00:00:00 is
    /// midnight, any other two hours.
    static func of(_ until: Int64?, calendar: Calendar = .current) -> DispatchSpan {
        guard let until else { return .forever }
        let time = calendar.dateComponents([.hour, .minute, .second], from: Date(timeIntervalSince1970: Double(until) / 1000))
        return time.hour == 0 && time.minute == 0 && time.second == 0 ? .midnight : .twoHours
    }
}

/// `PUT /api/dispatch`: off for a span, or back on (no span).
struct DispatchSwitch: Encodable, Equatable {
    let off: Bool
    let span: DispatchSpan?

    enum CodingKeys: String, CodingKey { case off, span = "for" }
}

struct SeatStatusList: Decodable, Equatable {
    let seats: [SeatStatus]
    /// nil from a server that does not say.
    let dispatch: DispatchState?
    /// Claude Code's and Codex's subscription quota; empty when none is fresh enough or from an older server.
    let quota: [QuotaAccount]
    var dispatches: [SeatDispatch] = []

    init(seats: [SeatStatus], dispatch: DispatchState? = nil, quota: [QuotaAccount] = []) {
        self.seats = seats
        self.dispatch = dispatch
        self.quota = quota
    }

    enum CodingKeys: String, CodingKey { case seats, dispatch, quota, dispatches }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        seats = (c.lenient([Lossy<SeatStatus>].self, .seats) ?? []).compactMap(\.value)
        dispatch = c.lenient(DispatchState.self, .dispatch)
        dispatches = (c.lenient([Lossy<SeatDispatch>].self, .dispatches) ?? []).compactMap(\.value)
        quota = (c.lenient([Lossy<QuotaAccount>].self, .quota) ?? []).compactMap(\.value)
    }
}

/// One account's subscription quota in `GET /api/seats/status` (docs/app-api.md「额度」): `name` is claude or codex,
/// `at` when it was read (ms). Only percentages and reset times, never an account.
struct QuotaAccount: Decodable, Equatable {
    struct Window: Decodable, Equatable {
        /// 5h or week.
        let window: String
        /// Percent used, 0–100.
        let used: Int
        /// When it resets (ms); nil when it already has.
        let resetsAt: Int64?

        init(window: String, used: Int, resetsAt: Int64? = nil) {
            self.window = window; self.used = used; self.resetsAt = resetsAt
        }

        enum CodingKeys: String, CodingKey { case window, used, resetsAt }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            guard let window = c.lenient(String.self, .window), let used = c.lenient(Double.self, .used) else {
                throw DecodingError.dataCorruptedError(forKey: .used, in: c, debugDescription: "quota window without use")
            }
            self.window = window
            self.used = min(100, max(0, Int(used.rounded())))
            resetsAt = c.millis(.resetsAt)
        }
    }

    let name: String
    let at: Int64
    let windows: [Window]

    init(name: String, at: Int64, windows: [Window]) {
        self.name = name; self.at = at; self.windows = windows
    }

    enum CodingKeys: String, CodingKey { case name, at, windows }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        guard let name = c.lenient(String.self, .name) else {
            throw DecodingError.dataCorruptedError(forKey: .name, in: c, debugDescription: "quota without name")
        }
        self.name = name
        at = c.millis(.at) ?? 0
        windows = (c.lenient([Lossy<Window>].self, .windows) ?? []).compactMap(\.value)
    }
}

struct TaskModelRef: Codable, Equatable { let ns: String; let id: String }
struct TaskSelection: Codable, Equatable { let model: TaskModelRef; let effort: String?
    enum CodingKeys: String, CodingKey { case model, effort }
    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(model, forKey: .model)
        if let effort { try c.encode(effort, forKey: .effort) } else { try c.encodeNil(forKey: .effort) }
    }
}
struct TaskOptions: Decodable, Equatable {
    struct Model: Decodable, Equatable, Identifiable {
        let choice: String; let selection: TaskModelRef; let label: String; let maker: String?
        let efforts: [String?]; let local: String?
        var id: String { choice }
    }
    struct Computer: Decodable, Equatable, Identifiable {
        let id: String; let name: String; let isSelf: Bool
        enum CodingKeys: String, CodingKey { case id, name; case isSelf = "self" }
    }
    struct Cell: Decodable, Equatable {
        let choice: String; let effort: String?; let computer: String; let state: String; let why: String?
        /// For why "cannot-lead": the tool the model is only in, as Settings names it.
        var tool: String? = nil
        var note: String? {
            if state == "metered-consent" { return L.api.metered }
            if why == "cannot-lead", let tool, !tool.isEmpty { return L.newTask.onlyIn(tool) }
            return why.flatMap { L.newTask.computerError($0) }
        }
    }
    let models: [Model]; let computers: [Computer]; let cells: [Cell]
    func cell(_ choice: String, _ effort: String?, _ computer: String) -> Cell? {
        let matches = cells.filter { $0.choice == choice && $0.effort == effort && (computer.isEmpty || $0.computer == computer) }
        return computer.isEmpty ? matches.first { $0.state == "ready" } ?? matches.first : matches.first
    }
    /// The tier a task goes out on, worked out at each use (as the Mac's exactPick): a tier the model does not
    /// take becomes its first named one; and on Auto no tier at all, where only a metered account runs the model
    /// that way, becomes the first named tier a computer runs ready — leaving the tier alone never lands on metered
    /// billing. A model with no named tier keeps nil, and so does 默认 picked with its computer pinned.
    func effort(_ choice: String, _ picked: String?, _ computer: String) -> String? {
        guard let model = models.first(where: { $0.choice == choice }) else { return picked }
        let named = model.efforts.compactMap { $0 }
        if !model.efforts.contains(picked) { return named.first }
        guard picked == nil, computer.isEmpty, !named.isEmpty, cell(choice, nil, "")?.state != "ready" else { return picked }
        return named.first { cell(choice, $0, "")?.state == "ready" } ?? named.first
    }
    /// A running task on `computer` may move to: each tier there that runs ready, or only billed by use
    /// (`metered`: shown 按量, picked only after the owner says yes). A model with neither is not offered (empty).
    func switchTiers(_ model: Model, on computer: String) -> [SwitchTier] {
        model.efforts.compactMap { tier in
            switch cell(model.choice, tier, computer)?.state {
            case "ready": return SwitchTier(tier: tier, metered: false)
            case "metered-consent": return SwitchTier(tier: tier, metered: true)
            default: return nil
            }
        }
    }
    struct SwitchTier: Equatable { let tier: String?; let metered: Bool }
    /// On Auto, a model no computer runs ready but one runs metered: picking it pins that computer and the send still asks.
    func autoMetered(_ choice: String, _ effort: String?) -> Computer? {
        if cell(choice, effort, "")?.state == "ready" { return nil }
        let hosts = computers.filter { cell(choice, effort, $0.id)?.state == "metered-consent" }
        return hosts.first { $0.isSelf } ?? hosts.first
    }
}

/// New task's model source, grouped for the panel's first two steps: makers in the order they first offer a
/// model, each maker's models under it.
extension TaskOptions {
    /// One maker's models, in the order the offers came; `maker` nil is the models that name none, together.
    struct ModelGroup: Equatable, Identifiable {
        var maker: String?
        var models: [Model]
        /// nil for the maker-less group, which no real maker name can collide with.
        var id: String { maker ?? "\u{0}maker-other" }
    }

    /// The makers in the order they first offer a model; a model without a maker joins one group where the first of
    /// them comes. The panel lists each maker's models under it, as the Mac's maker → model → tier.
    func modelGroups() -> [ModelGroup] {
        var groups: [ModelGroup] = []
        for model in models {
            if let index = groups.firstIndex(where: { $0.maker == model.maker }) {
                groups[index].models.append(model)
            } else {
                groups.append(ModelGroup(maker: model.maker, models: [model]))
            }
        }
        return groups
    }
}

/// A credential appears once; a session already using direct API keeps that tool.
func identitySeats(_ seats: [Seat], keeping current: String?) -> [Seat] {
    func key(_ seat: Seat) -> [String?] { [seat.identity ?? seat.name, seat.model, seat.effort] }
    var rows: [Seat] = []
    for seat in seats {
        if let i = rows.firstIndex(where: { key($0) == key(seat) }) {
            if seat.name == current || (rows[i].name != current && rows[i].adapter == "native-api" && seat.adapter != "native-api") {
                rows[i] = seat
            }
        } else { rows.append(seat) }
    }
    return rows
}

/// Partition availability before merging so a paused CLI cannot hide a usable direct connection.
func panelSeatGroups(_ seats: [Seat], keeping current: String?, merge: Bool, isOff: (Seat) -> Bool) -> (on: [Seat], off: [Seat]) {
    let on = seats.filter { !isOff($0) }, off = seats.filter(isOff)
    return merge ? (identitySeats(on, keeping: current), identitySeats(off, keeping: current)) : (on, off)
}
