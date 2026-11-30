import CoreGraphics
import Foundation
import Observation

/// Attachment bytes by ID (`GET /api/attachments/<id>`): memory, then files in Caches, then the server. An ID never
/// changes its bytes, so nothing goes stale; the files keep the most recently used ~200 MB. Uploads put their bytes
/// here too, so the owner's own pictures are never downloaded again. One download per ID at a time.
@MainActor
@Observable
final class AttachmentCache {
    /// Pixel sizes (rotation applied) of images seen so far, so rows can take the right shape before drawing.
    private(set) var sizes: [String: CGSize] = [:]

    @ObservationIgnored let directory: URL
    @ObservationIgnored let limitBytes: Int
    /// Downloads one attachment; set by the chat to its client's `downloadAttachment`.
    @ObservationIgnored var fetch: ((String) async throws -> Data)?
    @ObservationIgnored private let memory = NSCache<NSString, NSData>()
    @ObservationIgnored private var inFlight: [String: Task<Data, Error>] = [:]

    init(directory: URL = AttachmentCache.defaultDirectory, limitBytes: Int = 200 * 1024 * 1024,
         fetch: ((String) async throws -> Data)? = nil) {
        self.directory = directory
        self.limitBytes = limitBytes
        self.fetch = fetch
        memory.totalCostLimit = 48 * 1024 * 1024
    }

    nonisolated static var defaultDirectory: URL {
        let base = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first ?? FileManager.default.temporaryDirectory
        return base.appendingPathComponent("heya-attachments", isDirectory: true)
    }

    /// The bytes of an attachment, from wherever they are nearest.
    func data(for id: String) async throws -> Data {
        guard let name = Self.fileName(id) else { throw APIError.badRequest }
        if let held = memory.object(forKey: name as NSString) { return held as Data }
        if let running = inFlight[name] { return try await running.value }
        let directory = self.directory
        let fetch = self.fetch
        let task = Task<Data, Error> {
            let file = directory.appendingPathComponent(name)
            if let stored = await Self.read(file) { return stored }
            guard let fetch else { throw APIError.badRequest }
            let data = try await fetch(name)
            await Self.write(data, to: file)
            return data
        }
        inFlight[name] = task
        defer { inFlight[name] = nil }
        let data = try await task.value
        remember(data, name: name)
        trimSoon()
        return data
    }

    /// The bytes an upload just sent: kept under the ID the server gave them.
    func store(_ data: Data, for id: String) {
        guard let name = Self.fileName(id) else { return }
        remember(data, name: name)
        let file = directory.appendingPathComponent(name)
        Task.detached { await Self.write(data, to: file) }
        trimSoon()
    }

    /// Memory only: what is held right now, without waiting.
    func cached(_ id: String) -> Data? {
        Self.fileName(id).flatMap { memory.object(forKey: $0 as NSString) as Data? }
    }

    /// Unpairing: nothing of the conversation stays on the phone.
    func clear() {
        memory.removeAllObjects()
        sizes = [:]
        for task in inFlight.values { task.cancel() }
        inFlight = [:]
        try? FileManager.default.removeItem(at: directory)
    }

    private func remember(_ data: Data, name: String) {
        memory.setObject(data as NSData, forKey: name as NSString, cost: data.count)
        if sizes[name] == nil, let size = ImagePrep.pixelSize(data) { sizes[name] = size }
    }

    /// Attachment IDs are plain ID characters; anything else is never used as a file name.
    nonisolated static func fileName(_ id: String) -> String? {
        try? APIClient.pathSegment(id)
    }

    // MARK: Files

    @ObservationIgnored private var trimScheduled = false

    private func trimSoon() {
        guard !trimScheduled else { return }
        trimScheduled = true
        let directory = self.directory
        let limit = limitBytes
        Task { [weak self] in
            try? await Task.sleep(nanoseconds: 2_000_000_000)
            await Self.trim(directory, limit: limit)
            self?.trimScheduled = false
        }
    }

    /// Over the limit: the least recently used files go until three quarters of it is left.
    nonisolated static func trim(_ directory: URL, limit: Int) async {
        let keys: [URLResourceKey] = [.fileSizeKey, .contentModificationDateKey]
        guard let files = try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: keys) else { return }
        var entries = files.compactMap { url -> (url: URL, size: Int, date: Date)? in
            guard let values = try? url.resourceValues(forKeys: Set(keys)) else { return nil }
            return (url, values.fileSize ?? 0, values.contentModificationDate ?? .distantPast)
        }
        var total = entries.reduce(0) { $0 + $1.size }
        guard total > limit else { return }
        entries.sort { $0.date < $1.date }
        for entry in entries where total > limit * 3 / 4 {
            try? FileManager.default.removeItem(at: entry.url)
            total -= entry.size
        }
    }

    nonisolated private static func read(_ file: URL) async -> Data? {
        guard let data = try? Data(contentsOf: file) else { return nil }
        // Used now: the trim keeps it longer.
        try? FileManager.default.setAttributes([.modificationDate: Date()], ofItemAtPath: file.path)
        return data
    }

    nonisolated private static func write(_ data: Data, to file: URL) async {
        try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }
}
