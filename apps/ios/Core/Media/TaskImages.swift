import Foundation
import Observation

/// Retains successful uploads across retries. A refused attachment is uploaded again only once.
@MainActor @Observable
final class TaskImages {
    private(set) var images: [PreparedImage] = []
    private var ids: [Int: String] = [:]
    private var reuploaded = false

    func set(_ images: [PreparedImage]) { self.images = images; ids = [:]; reuploaded = false }
    func upload(client: APIClient) async throws -> [String]? {
        for (index, image) in images.enumerated() where ids[index] == nil {
            ids[index] = try await client.uploadAttachment(image.data, mime: image.mime).id
        }
        return images.isEmpty ? nil : images.indices.compactMap { ids[$0] }
    }
    func resetAfterConflict(_ error: Error) -> Bool {
        guard let api = error as? APIError, api.status == 409, api.code == "attachment",
              !images.isEmpty, !reuploaded else { return false }
        ids = [:]; reuploaded = true
        return true
    }
}

/// The reads of pictures still being prepared, by draft id: removing a picture stops its read, so an iCloud
/// original no longer downloads for nothing.
@MainActor
final class DraftLoads {
    private var tasks: [UUID: Task<Void, Never>] = [:]
    subscript(id: UUID) -> Task<Void, Never>? {
        get { tasks[id] }
        set { tasks[id] = newValue }
    }
    func done(_ id: UUID) { tasks[id] = nil }
    func cancel(_ id: UUID) { tasks.removeValue(forKey: id)?.cancel() }
    func cancelAll() { tasks.values.forEach { $0.cancel() }; tasks = [:] }
}

@MainActor @Observable
final class ImageDraft {
    private enum State {
        case preparing, ready(PreparedImage), failed(ImagePrepError?)
        var displayed: DraftImage.State {
            switch self {
            case .preparing: return .preparing
            case let .ready(image): return .ready(image)
            case let .failed(error): return .failed(error?.errorDescription ?? L.share.imagePickAgain)
            }
        }
    }
    private var drafts: [(id: UUID, state: State)] = []
    var images: [DraftImage] { drafts.map { DraftImage(id: $0.id, state: $0.state.displayed) } }
    var ready: [PreparedImage] { images.compactMap { if case let .ready(image) = $0.state { return image }; return nil } }
    var preparing: Bool { images.contains { $0.state == .preparing } }
    private let loads = DraftLoads()
    func remove(_ id: UUID) { drafts.removeAll { $0.id == id }; loads.cancel(id) }
    func clear() { drafts = []; loads.cancelAll() }
    func restore(_ images: [PreparedImage]) {
        drafts = images.map { (id: UUID(), state: .ready($0)) }
    }
    func add(_ load: @escaping () async throws -> Data) {
        guard images.count < ImagePrep.maxCount else { return }
        let id = UUID()
        drafts.append((id: id, state: .preparing))
        loads[id] = Task {
            let state: State
            do {
                let data = try await load()
                let result = try await Task.detached { try ImagePrep.prepare(data) }.value
                state = .ready(result)
            } catch { state = .failed(error as? ImagePrepError) }
            loads.done(id)
            if let index = drafts.firstIndex(where: { $0.id == id }) { drafts[index].state = state }
        }
    }
}
