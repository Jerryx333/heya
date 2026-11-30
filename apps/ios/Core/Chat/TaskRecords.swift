import Foundation

/// What this phone last read of each task (老板在  同意另开：heya 重启、电脑忙的那几十秒，任务页整页空白
/// 转圈): the page shows it at once and reads heya behind it. Kept as heya sent it (`GET /api/tasks/<id>`), so fields
/// this App does not know survive; the newest `maxEntries` of the timeline, at most `maxTasks` tasks and `maxBytes`
/// in all, the ones read longest ago going first. Signing out or another Mac forgets them all (`AppModel`).
/// `directory` nil keeps them in memory only (tests, the design demo).
final class TaskRecords {
    static let maxEntries = 200
    static let maxTasks = 40
    static let maxBytes = 4 << 20
    /// One task past this is cut to fewer entries, so one long task cannot push out all the others.
    static let maxTaskBytes = 1 << 20

    /// `Application Support/heya/tasks/`, next to the outbox.
    static var defaultDirectory: URL {
        FileOutboxStore.defaultURL.deletingLastPathComponent().appendingPathComponent("tasks", isDirectory: true)
    }

    private let directory: URL?
    /// What was read or kept this run, so a page built again does not read the disk again.
    private var decoded: [Int: TaskDetail] = [:]
    /// The bytes when there is no directory, with when they were kept.
    private var memory: [Int: (data: Data, at: Date)] = [:]
    private let now: () -> Date
    /// What heya last sent for each task this run, so the page's polling every 3 seconds writes only a change.
    private var lastSent: [Int: Data] = [:]
    /// When each task was last marked read, so a page built again and again marks it once a minute at most.
    private var touched: [Int: Date] = [:]

    init(directory: URL?, now: @escaping () -> Date = Date.init) {
        self.directory = directory
        self.now = now
    }

    /// The record kept for the task, or nil when it was never read here (or what is on disk no longer reads).
    /// Reading it counts as use: the tasks read longest ago go first, not the ones saved longest ago.
    func detail(_ id: Int) -> TaskDetail? {
        if let value = decoded[id] { touch(id); return value }
        guard let data = bytes(id) else { return nil }
        guard let value = try? JSONDecoder().decode(TaskDetail.self, from: data), value.task.id == id else {
            forget(id)
            return nil
        }
        decoded[id] = value
        touch(id)
        return value
    }

    /// Keeps what heya just sent for the task, cut to the newest entries; nothing when it does not read as a task.
    func keep(_ id: Int, data: Data) {
        if lastSent[id] == data, decoded[id] != nil { touch(id); return }
        guard let trimmed = Self.trim(data),
              let value = try? JSONDecoder().decode(TaskDetail.self, from: trimmed), value.task.id == id else { return }
        decoded[id] = value
        lastSent[id] = data
        touched[id] = now()
        if let directory {
            let url = file(id, in: directory)
            do {
                try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
                try trimmed.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
                // `.atomic` replaces the file; the date marks when it was last read, for which goes first.
                try? FileManager.default.setAttributes([.modificationDate: now()], ofItemAtPath: url.path)
            } catch { return }
        } else {
            memory[id] = (trimmed, now())
        }
        evict()
    }

    func forget(_ id: Int) {
        decoded[id] = nil
        lastSent[id] = nil
        touched[id] = nil
        memory[id] = nil
        if let directory { try? FileManager.default.removeItem(at: file(id, in: directory)) }
    }

    func forgetAll() {
        decoded = [:]
        lastSent = [:]
        touched = [:]
        memory = [:]
        if let directory { try? FileManager.default.removeItem(at: directory) }
    }

    /// The tasks kept, newest first (tests).
    var kept: [Int] { stored().map(\.id) }

    // MARK: -

    private func touch(_ id: Int) {
        let at = now()
        if let last = touched[id], at.timeIntervalSince(last) < 60 { return }
        touched[id] = at
        if let directory {
            try? FileManager.default.setAttributes([.modificationDate: at], ofItemAtPath: file(id, in: directory).path)
        } else if memory[id] != nil {
            memory[id]?.at = at
        }
    }

    private func file(_ id: Int, in directory: URL) -> URL { directory.appendingPathComponent("\(id).json") }

    private func bytes(_ id: Int) -> Data? {
        guard let directory else { return memory[id]?.data }
        return try? Data(contentsOf: file(id, in: directory))
    }

    /// Every task kept with its size and when, newest first.
    private func stored() -> [(id: Int, size: Int, at: Date)] {
        let list: [(id: Int, size: Int, at: Date)]
        if let directory {
            let keys: [URLResourceKey] = [.fileSizeKey, .contentModificationDateKey]
            let urls = (try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: keys)) ?? []
            list = urls.compactMap { url in
                guard url.pathExtension == "json", let id = Int(url.deletingPathExtension().lastPathComponent),
                      let values = try? url.resourceValues(forKeys: Set(keys)) else { return nil }
                return (id, values.fileSize ?? 0, values.contentModificationDate ?? .distantPast)
            }
        } else {
            list = memory.map { ($0.key, $0.value.data.count, $0.value.at) }
        }
        return list.sorted { $0.at != $1.at ? $0.at > $1.at : $0.id > $1.id }
    }

    /// Drops the tasks read longest ago past `maxTasks` or `maxBytes`; the newest always stays.
    private func evict() {
        var total = 0
        for (index, item) in stored().enumerated() {
            total += item.size
            if index > 0 && (index >= Self.maxTasks || total > Self.maxBytes) { forget(item.id) }
        }
    }

    /// The task as heya sent it with only the newest `maxEntries` of its timeline, fewer while it is past
    /// `maxTaskBytes`; nil when it is not a JSON object with a timeline, or still too big with one entry.
    static func trim(_ data: Data) -> Data? {
        guard var object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              var timeline = object["timeline"] as? [Any] else { return nil }
        var limit = min(timeline.count, maxEntries)
        while true {
            timeline = Array(timeline.suffix(limit))
            object["timeline"] = timeline
            guard let out = try? JSONSerialization.data(withJSONObject: object) else { return nil }
            if out.count <= maxTaskBytes { return out }
            if limit <= 1 { return nil }
            limit /= 2
        }
    }
}
