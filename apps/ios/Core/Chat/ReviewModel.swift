import Foundation
import Observation

/// The Review group on the iPhone: the to-dos, which can be closed,
/// and research-use's reports, which can be started, edited, published, taken down and deleted as on the Mac
///. Search and Projects stay on the Mac. A heya that still keeps these to the
/// Mac answers 403 `local-only`; the group then hides until the next launch.
@MainActor @Observable
final class ReviewModel {
    private let client: APIClient
    private(set) var todos: [TodoItem] = []
    private(set) var reports: [ResearchReport] = []
    /// Answered once: the group shows.
    private(set) var ready = false
    private(set) var hidden = false
    /// Each line is kept as what to say, not as words said, so it follows the language shown.
    private var messageText: DeferredText?
    private var researchMessageText: DeferredText?
    private var busyText: DeferredText?
    private var noteText: DeferredText?
    private var errorText: DeferredText?
    var message: String? { messageText?.value }
    var researchMessage: String? { researchMessageText?.value }
    private(set) var closing: Set<Int> = []
    /// What a research write is doing, "Publishing and checking the site…"; one at a time, as heya runs them.
    var researchBusy: String? { busyText?.value }
    /// How the last research write went, or why it failed.
    var researchNote: String? {
        get { noteText?.value }
        set { noteText = newValue.map { DeferredText(verbatim: $0) } }
    }
    var researchError: String? {
        get { errorText?.value }
        set { errorText = newValue.map { DeferredText(verbatim: $0) } }
    }
    /// The task researching a question started here.
    private(set) var researchTask: Int?

    /// The Toolkit page, under Research.
    let toolkit: ToolkitModel

    init(client: APIClient) { self.client = client; toolkit = ToolkitModel(client: client) }

    var openCount: Int { todos.filter(\.isOpen).count }

    /// The Review pages this heya has beyond the to-dos (`GET /api/todos` `pages`); nil from a heya too old to say.
    private(set) var pages: [String]?
    /// Research and Toolkit only where the heya has them: a friend's heya has neither (as the Mac App).
    var hasResearch: Bool { pages?.contains("research") ?? true }
    var hasToolkit: Bool { pages?.contains("toolkit") ?? true }

    func loadTodos() async {
        guard !hidden else { return }
        do {
            let list = try await client.todos()
            todos = list.items
            pages = list.pages
            ready = true
            messageText = nil
        } catch {
            if Self.localOnly(error) { hidden = true } else { messageText = DeferredText(MacFailure(error).text) }
        }
    }

    /// Closes it with the note; nil on success, else why not.
    func close(_ item: TodoItem, note: String) async -> Bool {
        closing.insert(item.id)
        defer { closing.remove(item.id) }
        do {
            let closed = try await client.closeTodo(id: item.id, note: note)
            if let i = todos.firstIndex(where: { $0.id == item.id }) { todos[i] = closed }
            messageText = nil
            return true
        } catch APIError.http(409, "closed", _) {
            await loadTodos()
            return true
        } catch {
            messageText = DeferredText(MacFailure(error).text)
            return false
        }
    }

    func loadReports() async {
        do {
            reports = try await client.researchReports()
            researchMessageText = nil
        } catch APIError.http(404, "no-research", _) {
            reports = []
            researchMessageText = DeferredText(L.review.noFolder)
        } catch {
            researchMessageText = DeferredText(MacFailure(error).text)
        }
    }

    func report(_ slug: String) async throws -> ResearchReport {
        try await client.researchReport(slug: slug)
    }

    /// New research; true once its task is under way.
    func startResearch(_ question: String) async -> Bool {
        await researchWrite(DeferredText(L.review.starting)) {
            researchTask = try await client.startResearch(question: question)
            return nil
        }
    }

    /// Saves the three fields; the report as saved, nil when it failed.
    func saveResearch(_ report: ResearchReport, title: String, question: String, body: String) async -> ResearchReport? {
        var saved: ResearchReport?
        _ = await researchWrite(report.isPublished ? DeferredText(L.review.savingSite) : DeferredText(L.review.saving)) {
            let result = try await client.saveResearch(slug: report.slug, title: title, question: question, body: body)
            saved = result.report
            return !result.changed ? DeferredText(L.review.unchanged) : result.deployed ? DeferredText(L.review.savedSite) : DeferredText(L.review.saved)
        }
        return saved
    }

    func publishResearch(_ report: ResearchReport) async -> Bool {
        await researchWrite(DeferredText(L.review.publishing)) {
            let result = try await client.publishResearch(slug: report.slug)
            return result.live ? DeferredText(L.review.publishedLive) : DeferredText(L.review.publishedPending)
        }
    }

    func unpublishResearch(_ report: ResearchReport) async -> Bool {
        await researchWrite(DeferredText(L.review.unpublishing)) {
            let result = try await client.unpublishResearch(slug: report.slug)
            return DeferredText(result.note(L.review.unpublished))
        }
    }

    func deleteResearch(_ report: ResearchReport) async -> Bool {
        await researchWrite(report.isPublished ? DeferredText(L.review.deletingSite) : DeferredText(L.review.deleting)) {
            let result = try await client.deleteResearch(slug: report.slug)
            return DeferredText(result.note(result.deployed ? L.review.deletedSite : L.review.deleted))
        }
    }

    /// Runs one write with its busy line; on success its note shows and the list is read again.
    private func researchWrite(_ busy: DeferredText, _ work: () async throws -> DeferredText?) async -> Bool {
        guard busyText == nil else { return false }
        busyText = busy
        errorText = nil
        noteText = nil
        defer { busyText = nil }
        do {
            noteText = try await work()
            await loadReports()
            return true
        } catch {
            errorText = DeferredText(Self.describeResearch(error))
            await loadReports()
            return false
        }
    }

    /// A write that went past Cloudflare's 100 seconds or the phone's wait still runs on the Mac.
    static func describeResearch(_ error: Error) -> String {
        switch error {
        case APIError.http(409, "state-changed", _): return L.review.stateChanged
        case APIError.http(404, "not-found", _): return L.review.reportGone
        case APIError.http(502, "deploy-failed", _): return L.review.deployFailed
        case APIError.http(504, "research-timeout", _): return L.review.researchTimeout
        case APIError.http(524, _, _), APIError.transport(.timedOut): return L.review.stillWorking
        case APIError.http(502, "research-failed", _): return L.review.researchFailed
        case APIError.http(503, "busy", _): return L.review.notReady
        default: return MacFailure(error).text
        }
    }

    private static func localOnly(_ error: Error) -> Bool {
        if case APIError.http(403, "local-only", _) = error { return true }
        return false
    }
}
