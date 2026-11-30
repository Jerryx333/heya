import Foundation

/// The tool family on the owner's Macs (`GET /api/toolkit`): heya runs `use status` and `use upgrade --check` on
/// each Mac once a day and keeps the last answer; nothing is upgraded without the owner.
struct Toolkit: Decodable, Equatable {
    /// When the last check ran, milliseconds; nil before the first.
    let checkedAt: Int64?
    let machines: [ToolkitMachine]
    let tools: [ToolkitTool]

    init(checkedAt: Int64?, machines: [ToolkitMachine], tools: [ToolkitTool]) {
        self.checkedAt = checkedAt; self.machines = machines; self.tools = tools
    }

    enum CodingKeys: String, CodingKey { case checkedAt, machines, tools }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        checkedAt = c.millis(.checkedAt)
        machines = (c.lenient([Lenient<ToolkitMachine>].self, .machines) ?? []).compactMap(\.value)
        tools = (c.lenient([Lenient<ToolkitTool>].self, .tools) ?? []).compactMap(\.value)
    }
}

/// One element that fails to decode is left out, not the whole list.
private struct Lenient<T: Decodable>: Decodable {
    let value: T?
    init(from decoder: Decoder) throws { value = try? T(from: decoder) }
}

struct ToolkitMachine: Decodable, Equatable, Identifiable {
    let name: String
    /// When this Mac last answered; nil when it never has.
    let checkedAt: Int64?
    /// When the last try that failed ran, with why: `unreachable`, `no-use` or `failed`.
    let triedAt: Int64?
    let error: String?

    var id: String { name }

    init(name: String, checkedAt: Int64?, triedAt: Int64? = nil, error: String? = nil) {
        self.name = name; self.checkedAt = checkedAt; self.triedAt = triedAt; self.error = error
    }

    enum CodingKeys: String, CodingKey { case name, checkedAt, triedAt, error }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        name = try c.decode(String.self, forKey: .name)
        checkedAt = c.millis(.checkedAt)
        triedAt = c.millis(.triedAt)
        error = c.lenient(String.self, .error)
    }
}

struct ToolkitTool: Decodable, Equatable, Identifiable {
    let name: String
    /// By machine name; a Mac without the tool has none.
    let cells: [String: ToolkitCell]

    var id: String { name }

    init(name: String, cells: [String: ToolkitCell]) { self.name = name; self.cells = cells }

    enum CodingKeys: String, CodingKey { case name, cells }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        name = try c.decode(String.self, forKey: .name)
        cells = (c.lenient([String: Lenient<ToolkitCell>].self, .cells) ?? [:]).compactMapValues(\.value)
    }

    /// How many upgrades this tool has waiting, a fork behind its upstream counted too.
    var upgrades: Int { cells.values.reduce(0) { $0 + $1.upgrades } }
}

struct ToolkitCell: Decodable, Equatable {
    /// What the Mac has; nil when the tool does not say.
    let version: String?
    /// `current`, `behind`, `pinned`, `manual`, `failed` or `unknown`; anything else reads as unknown.
    let state: String
    let latest: String?
    /// The owner's note on a tool held at their own fork build, which does not follow upstream.
    let pinned: String?
    let note: String?
    let fork: ToolkitFork?

    init(version: String?, state: String, latest: String? = nil, pinned: String? = nil, note: String? = nil, fork: ToolkitFork? = nil) {
        self.version = version; self.state = state; self.latest = latest; self.pinned = pinned; self.note = note; self.fork = fork
    }

    enum CodingKeys: String, CodingKey { case version, state, latest, pinned, note, fork }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        version = c.lenient(String.self, .version)
        state = c.lenient(String.self, .state) ?? "unknown"
        latest = c.lenient(String.self, .latest)
        pinned = c.lenient(String.self, .pinned)
        note = c.lenient(String.self, .note)
        fork = c.lenient(ToolkitFork.self, .fork)
    }

    var isBehind: Bool { state == "behind" }
    var upgrades: Int { (isBehind ? 1 : 0) + (fork?.state == "behind" ? 1 : 0) }

    /// "1.5.280 → 1.5.281" when behind, else the version ("?" when it gives none).
    var versionText: String {
        let have = version ?? "?"
        return isBehind ? "\(have) → \(latest ?? L.toolkit.newer)" : have
    }

    /// The word after the version: nil for an ordinary one; a state this App does not know reads Unknown.
    var label: String? {
        switch state {
        case "pinned": return L.toolkit.pinned
        case "manual": return L.toolkit.manual
        case "failed": return L.toolkit.failed
        case "current", "behind": return nil
        default: return L.toolkit.unknown
        }
    }

    /// "fork 3 behind" for a fork with upstream commits it has not merged.
    var forkText: String? {
        guard let fork, fork.state == "behind" else { return nil }
        return L.toolkit.forkBehind(fork.behind)
    }

    /// The small print: the pin's note, else why it is manual or failed.
    var detail: String? {
        if state == "pinned" { return pinned }
        if state == "manual" || state == "failed" { return note ?? fork?.note }
        return nil
    }
}

struct ToolkitFork: Decodable, Equatable {
    let state: String
    let behind: Int?
    let note: String?

    init(state: String, behind: Int? = nil, note: String? = nil) { self.state = state; self.behind = behind; self.note = note }

    enum CodingKeys: String, CodingKey { case state, behind, note }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        state = c.lenient(String.self, .state) ?? "unknown"
        behind = c.integer(.behind)
        note = c.lenient(String.self, .note)
    }
}

/// What the Toolkit page shows from a check.
enum ToolkitSummary {
    static func upgrades(_ toolkit: Toolkit) -> Int { toolkit.tools.reduce(0) { $0 + $1.upgrades } }

    /// "3 upgrades available", or "All up to date".
    static func headline(_ toolkit: Toolkit) -> String {
        L.toolkit.upgrades(upgrades(toolkit))
    }

    /// Tools with an upgrade first, otherwise in heya's order.
    static func ordered(_ tools: [ToolkitTool]) -> [ToolkitTool] {
        tools.enumerated().sorted { a, b in
            let x = a.element.upgrades > 0 ? 0 : 1, y = b.element.upgrades > 0 ? 0 : 1
            return x != y ? x < y : a.offset < b.offset
        }.map(\.element)
    }

    /// A line for each Mac whose last try failed: "example-mac-b didn't answer at 9:00; showing Nov 3, 9:00".
    static func problems(_ toolkit: Toolkit, time: (Int64) -> String) -> [String] {
        toolkit.machines.compactMap { machine in
            guard let error = machine.error else { return nil }
            return L.toolkit.problem(machine.name, code: error, tried: machine.triedAt.map(time), checked: machine.checkedAt.map(time))
        }
    }

    /// 「11月4日 09:00」 / "Nov 4, 09:00" in the phone's time zone.
    static func time(_ millis: Int64, zone: TimeZone = .current) -> String {
        return ClockFormat.stamp(Date(timeIntervalSince1970: TimeInterval(millis) / 1000), L.toolkit.dateFormat, timeZone: zone)
    }
}
