import Foundation
import Observation

struct EnglishStoreCourse: Decodable, Identifiable {
    let id, title, description: String
    let version, lessons, sentences: Int
    let size: Int64
    let installed: Int
    let update: Bool
    enum Action { case install, update, remove }
    var action: Action { installed == 0 ? .install : update ? .update : .remove }
    var label: String {
        switch action {
        case .install: return ET.t.storeDownload
        case .update: return ET.t.storeUpdate
        case .remove: return ET.t.storeRemove
        }
    }
}

@MainActor @Observable
final class EnglishStore {
    private(set) var courses: [EnglishStoreCourse] = []
    private(set) var loading = false
    private(set) var unavailable = false
    private(set) var busy: String?
    private(set) var failedID: String?
    private(set) var needsCatalog = false
    var removal: EnglishStoreCourse?
    private var failedRemove = false
    private let context: FeatureContext
    @ObservationIgnored var updatePacks: (EnglishCatalog) -> Void = { _ in }
    init(context: FeatureContext) { self.context = context }

    func refresh() async {
        guard !loading, busy == nil else { return }
        loading = true
        defer { loading = false }
        do {
            struct Answer: Decodable { let courses: [EnglishStoreCourse]; let error: String? }
            let answer = try JSONDecoder().decode(Answer.self, from: try await context.get("/api/store"))
            courses = answer.courses
            unavailable = answer.error?.isEmpty == false
        } catch { unavailable = true }
    }
    func confirmRemoval() async {
        guard let course = removal else { return }
        removal = nil
        await change(course.id, remove: true)
    }
    func retry() async {
        guard let id = failedID else { return }
        await change(id, remove: failedRemove)
    }
    func change(_ id: String, remove: Bool = false) async {
        guard busy == nil, !loading else { return }
        busy = id; failedID = nil
        var changed = needsCatalog
        do {
            if !needsCatalog {
                let body = try JSONSerialization.data(withJSONObject: ["id": id])
                let data = try await context.post(remove ? "/api/store/remove" : "/api/store/install", body)
                struct Answer: Decodable { let ok: Bool }
                guard try JSONDecoder().decode(Answer.self, from: data).ok else { throw URLError(.badServerResponse) }
                changed = true
            }
            let catalog = try JSONDecoder().decode(EnglishCatalog.self, from: try await context.get("/api/packs"))
            updatePacks(catalog)
            needsCatalog = false
        } catch {
            needsCatalog = changed
            failedID = id; failedRemove = remove
        }
        busy = nil
        await refresh()
    }
}
