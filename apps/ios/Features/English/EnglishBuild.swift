import Foundation
import Observation

struct EnglishBuildJob: Decodable, Identifiable {
    let id, packId, title, kind, state: String
    let done, total: Int
    let error: String?
    var progress: String {
        switch state {
        case "queued": return ET.t.queued
        case "splitting": return ET.t.splitting
        case "filling": return ET.t.filling(done, total)
        case "done": return ET.t.buildDone(title)
        case "failed": return EnglishBuild.message(error)
        default: return ET.t.preparing
        }
    }
}

@MainActor @Observable
final class EnglishBuild {
    static let interval: Duration = .seconds(3)
    var supported = false
    var jobs: [EnglishBuildJob] = []
    var text = ""
    var scene = ""
    var count = 10
    var saving = false
    private var errorCode: String?
    var error: String? { errorCode.map(Self.message) }
    private enum PollFailure { case packs, progress }
    private var pollFailure: PollFailure?
    var pollError: String? { pollFailure.map { $0 == .packs ? ET.t.packsUnavailable : ET.t.progressUnavailable } }
    private let context: FeatureContext
    private var pending: Request?
    private var retryID: String?
    private var epoch = 0
    private var fetching = false
    private var visible = true
    private var seen: Set<String> = []
    private var needsPacks = false
    @ObservationIgnored private var polling: Task<Void, Never>?
    @ObservationIgnored var updatePacks: (EnglishCatalog) -> Void = { _ in }
    private struct Request: Encodable {
        let requestID, kind, value: String
        let count: Int?
    }
    init(context: FeatureContext) { self.context = context }
    nonisolated static func message(_ code: String?) -> String {
        switch code {
        case "both-filled": return ET.t.oneInput
        case "ai-unavailable": return ET.t.aiUnavailable
        case "ai-bad-output": return ET.t.aiBadOutput
        case "too-long": return ET.t.tooLong
        case "invalid": return ET.t.invalid
        default: return ET.t.buildFailed
        }
    }
    var bothFilled: Bool { !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !scene.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    var usesText: Bool { !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    func submit() async {
        guard !saving else { return }
        retryID = nil
        guard !bothFilled else { errorCode = "both-filled"; return }
        let kind = usesText ? "text" : "scene"
        let value = (usesText ? text : scene).trimmingCharacters(in: .whitespacesAndNewlines)
        let count: Int? = usesText ? nil : self.count
        guard !value.isEmpty, (count.map { (8...12).contains($0) } ?? true) else { errorCode = "invalid"; return }
        guard value.unicodeScalars.count <= 4000 else { errorCode = "too-long"; return }
        if pending?.kind != kind || pending?.value != value || pending?.count != count {
            pending = Request(requestID: UUID().uuidString, kind: kind, value: value, count: count)
        }
        guard let request = pending, let body = try? JSONEncoder().encode(request) else { return }
        saving = true; errorCode = nil
        defer { saving = false }
        do {
            _ = try await context.post("/api/packs/build", body)
            pending = nil
            if request.kind == "text", text.trimmingCharacters(in: .whitespacesAndNewlines) == request.value { text = "" }
            if request.kind == "scene", scene.trimmingCharacters(in: .whitespacesAndNewlines) == request.value { scene = "" }
            if visible { await refresh() }
        } catch { self.errorCode = FeatureContext.failureCode(error) ?? "unknown" }
    }
    func retry(_ id: String) async {
        guard !saving else { return }
        saving = true; errorCode = nil; retryID = id
        defer { saving = false }
        // IDs are one path component, even if a future service uses characters needing escaping.
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-_"))
        guard let escaped = id.addingPercentEncoding(withAllowedCharacters: allowed) else { return }
        do {
            _ = try await context.post("/api/packs/build/\(escaped)/retry", Data("{}".utf8))
            if visible { await refresh() }
        } catch { self.errorCode = FeatureContext.failureCode(error) ?? "unknown" }
    }
    func retryLast() async {
        if let retryID { await retry(retryID) } else { await submit() }
    }
    func refresh() async {
        guard !fetching else { return }
        fetching = true
        let current = epoch
        defer { if current == epoch { fetching = false } }
        do {
            struct Answer: Decodable { let jobs: [EnglishBuildJob] }
            let answer = try JSONDecoder().decode(Answer.self, from: try await context.get("/api/packs/build"))
            guard current == epoch, !Task.isCancelled else { return }
            supported = true; jobs = answer.jobs; pollFailure = nil
            for job in jobs where job.state == "done" && !seen.contains(job.id) {
                needsPacks = true; seen.insert(job.id)
            }
            if needsPacks {
                do {
                    let packs = try JSONDecoder().decode(EnglishCatalog.self, from: try await context.get("/api/packs"))
                    guard current == epoch, !Task.isCancelled else { return }
                    updatePacks(packs)
                    needsPacks = false
                } catch { if current == epoch { pollFailure = .packs } }
            }
        } catch {
            guard current == epoch, !Task.isCancelled else { return }
            if FeatureContext.status(error) == 404 {
                supported = false; jobs = []; pollFailure = nil
                hidden()
            } else { pollFailure = .progress }
        }
    }
    func shown() {
        hidden(); visible = true
        polling = Task { [weak self] in
            while !Task.isCancelled, self != nil {
                await self?.refresh()
                do { try await Task.sleep(for: Self.interval) } catch { return }
            }
        }
    }
    func hidden() { visible = false; epoch += 1; fetching = false; polling?.cancel(); polling = nil }
}
