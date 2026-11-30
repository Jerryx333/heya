import Foundation

/// Failures of a call to the heya daemon, keeping what the contract says about each one.
enum APIError: Error, Equatable {
    /// A non-200 answer; `code` is the `error` field of the JSON body, `retryAfter` the `Retry-After` seconds.
    case http(status: Int, code: String?, retryAfter: TimeInterval?)
    /// No answer: offline, refused, timed out, …
    case transport(URLError.Code)
    /// An answer that is not what the contract promises.
    case badResponse
    /// The app built a request it cannot sign as sent (a bug, not a server problem).
    case badRequest
    case incompatible(APIIncompatibility)

    static func from(_ response: HTTPURLResponse, body: Data) -> APIError {
        let code = (try? JSONDecoder().decode(ErrorBody.self, from: body))?.error
        let retryAfter = response.value(forHTTPHeaderField: "Retry-After")
            .flatMap { TimeInterval($0.trimmingCharacters(in: .whitespaces)) }
            .flatMap { $0 >= 0 ? $0 : nil }
        return .http(status: response.statusCode, code: code, retryAfter: retryAfter)
    }

    var status: Int? {
        if case let .http(status, _, _) = self { return status }
        return nil
    }

    var code: String? {
        if case let .http(_, code, _) = self { return code }
        return nil
    }

    var retryAfter: TimeInterval? {
        if case let .http(_, _, retryAfter) = self { return retryAfter }
        return nil
    }

    /// The device was revoked, or the owner did not confirm the pairing: start over.
    var isRevoked: Bool { status == 403 && code == "revoked" }
    /// Paired, but not yet confirmed in the Mac terminal.
    var isPending: Bool { status == 403 && code == "pending" }

    /// Worth trying again later with the very same request content (for messages: the same `clientId`).
    /// 401 is included: a skewed clock or a daemon that lost its state may recover, and dropping the owner's
    /// message would be worse than retrying it.
    var isTransient: Bool {
        switch self {
        case .transport: return true
        case .badResponse, .incompatible: return true
        case .badRequest: return false
        case let .http(status, _, _):
            return status == 401 || status == 408 || status == 429 || status >= 500
        }
    }

    /// One line for the owner, in the app's language. Never includes request content.
    var userMessage: String {
        switch self {
        case .transport(.notConnectedToInternet), .transport(.networkConnectionLost):
            return L.api.offline
        case .transport(.timedOut):
            return L.api.timedOut
        case .transport:
            return L.api.macUnreachable
        case .badResponse:
            return L.api.badResponse
        case .badRequest:
            return L.api.badRequest
        case let .incompatible(reason):
            return reason.message
        case let .http(status, code, _):
            switch (status, code) {
            case (400, _): return L.api.invalidRequest
            case (401, _): return L.api.signatureRejected
            case (403, _): return L.api.revoked
            case (409, "sent"): return L.task.alreadySent
            case (409, "dependent"): return L.task.withdrawDependent
            case (413, _): return L.api.tooLong
            case (503, "starting"): return L.api.starting
            case (503, _): return L.api.busy
            default: return L.api.httpError(status)
            }
        }
    }
}

/// Signed calls to the heya daemon, over the Heya account's relay (`RelayURLProtocol`). Every request carries the
/// `X-Heya-*` headers.
final class APIClient {
    let baseURL: URL
    let signer: RequestSigner
    let deviceId: String?
    let versionGate: APIVersionGate?
    private let session: URLSession
    private let streamSession: URLSession

    init(baseURL: URL, signer: RequestSigner, deviceId: String?,
         session: URLSession = APIClient.defaultSession, streamSession: URLSession = APIClient.defaultStreamSession,
         checksAPIVersion: Bool = true) {
        self.baseURL = baseURL
        self.signer = signer
        self.deviceId = deviceId
        self.session = session
        self.streamSession = streamSession
        versionGate = checksAPIVersion ? APIVersionGate() : nil
    }

    static let defaultSession: URLSession = URLSession(configuration: configuration(idleTimeout: 30))
    /// The SSE stream sends a `: ping` every 25 seconds, so 70 quiet seconds mean the connection is gone.
    static let defaultStreamSession: URLSession = URLSession(configuration: configuration(idleTimeout: 70))

    static func configuration(idleTimeout: TimeInterval) -> URLSessionConfiguration {
        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = idleTimeout
        config.timeoutIntervalForResource = 24 * 3600
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.urlCache = nil
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.waitsForConnectivity = false
        return config
    }

    // MARK: Endpoints

    func me() async throws -> MeResponse {
        try Self.decode(MeResponse.self, try await perform(try makeRequest(method: "GET", path: "/api/me", body: nil)))
    }

    /// Newest first. Without `before`, the latest page.
    func history(before: Int64? = nil, limit: Int? = nil) async throws -> HistoryPage {
        try Self.decode(HistoryPage.self, try await perform(try makeRequest(method: "GET", path: Self.historyPath(before: before, limit: limit), body: nil)))
    }

    /// With `quote`, a late answer to a question whose round has ended; with `attachments`, the IDs of images
    /// uploaded for it (`text` may then be empty).
    func sendMessage(clientId: String, text: String, quote: MessageQuote? = nil, attachments: [String]? = nil, handoff: MessageHandoff? = nil) async throws -> SendResponse {
        let body = try Self.encode(MessageRequest(clientId: clientId, text: text, quote: quote,
                                                  attachments: attachments?.isEmpty == false ? attachments : nil, handoff: handoff))
        return try Self.decode(SendResponse.self, try await perform(try makeRequest(method: "POST", path: "/api/messages", body: body)))
    }

    /// `POST /api/attachments`: the image's bytes as they are, typed by `mime`. 201 with the new attachment's ID.
    func uploadAttachment(_ data: Data, mime: String) async throws -> UploadedAttachment {
        let request = try makeRequest(method: "POST", path: "/api/attachments", body: data, contentType: mime)
        let uploaded = try Self.decode(UploadedAttachment.self, try await perform(request, accepting: [201]).data)
        guard (try? Self.pathSegment(uploaded.id)) != nil else { throw APIError.badResponse }
        return uploaded
    }

    /// `GET /api/attachments/<id>`: the attachment's bytes.
    func downloadAttachment(id: String) async throws -> Data {
        let request = try makeRequest(method: "GET", path: "/api/attachments/" + Self.pathSegment(id), body: nil, accept: "image/*")
        let data = try await perform(request)
        guard !data.isEmpty else { throw APIError.badResponse }
        return data
    }

    /// `POST /api/approvals/<id>`. A 409 (decided elsewhere, expired, voided) is a result, not an error.
    func decideApproval(id: String, approve: Bool, reason: String? = nil) async throws -> CardSubmitResult {
        let body = try Self.encode(ApprovalRequest(decision: approve ? "approve" : "reject", reason: approve ? nil : reason))
        return try await submitCard(path: "/api/approvals/" + Self.pathSegment(id), body: body)
    }

    /// `POST /api/questions/<id>`. A 409 (answered already, expired, voided, ended) is a result, not an error.
    func answerQuestion(id: String, _ answer: QuestionAnswer) async throws -> CardSubmitResult {
        try await submitCard(path: "/api/questions/" + Self.pathSegment(id), body: try Self.encode(answer))
    }

    /// `POST /api/presence`: the phone crossed its home or office circle (FenceOutbox). No coordinates.
    func reportPresence(_ crossing: FenceCrossing) async throws {
        _ = try await perform(try makeRequest(method: "POST", path: "/api/presence", body: Self.encode(crossing)))
    }

    func pending() async throws -> PendingList {
        try Self.decode(PendingList.self, try await perform(try makeRequest(method: "GET", path: "/api/pending", body: nil)))
    }

    func statusData() async throws -> Data {
        try await perform(try makeRequest(method: "GET", path: "/api/status", body: nil))
    }

    func status() async throws -> StatusReport {
        let data = try await statusData()
        do {
            return try StatusReport.parse(data)
        } catch {
            throw APIError.badResponse
        }
    }

    func seats() async throws -> SeatsResponse {
        try Self.decode(SeatsResponse.self, try await perform(try makeRequest(method: "GET", path: "/api/seats", body: nil)))
    }

    func seatStatus() async throws -> SeatStatusList {
        try Self.decode(SeatStatusList.self, try await perform(try makeRequest(method: "GET", path: "/api/seats/status", body: nil)))
    }

    /// `GET /api/tasks/dirs`: folders tasks worked in on the Mac, the one used last first.
    func taskDirs() async throws -> TaskDirsResponse {
        try Self.decode(TaskDirsResponse.self, try await perform(try makeRequest(method: "GET", path: "/api/tasks/dirs", body: nil)))
    }

    /// `GET /api/computers`: the account's other computers, for New task's 电脑. A heya from before it answers 404.
    func taskOptions(cwd: String = "", attachments: Bool = false, privateWork: Bool = false, lockMaker: String? = nil) async throws -> TaskOptions {
        var parts = URLComponents()
        parts.queryItems = [URLQueryItem(name: "attachments", value: attachments ? "true" : "false")]
        if !cwd.isEmpty { parts.queryItems?.append(URLQueryItem(name: "cwd", value: cwd)) }
        parts.queryItems?.append(URLQueryItem(name: "privateWork", value: privateWork ? "true" : "false"))
        if let lockMaker { parts.queryItems?.append(URLQueryItem(name: "lockMaker", value: lockMaker)) }
        return try Self.decode(TaskOptions.self, try await perform(try makeRequest(method: "GET", path: "/api/task-options?" + (parts.percentEncodedQuery ?? ""), body: nil)))
    }
    func computers() async throws -> ComputersResponse {
        try Self.decode(ComputersResponse.self, try await perform(try makeRequest(method: "GET", path: "/api/computers", body: nil)))
    }

    /// `GET /api/tasks/lock`: what a task may be locked to, and what a lock cannot stop.
    func taskLockOptions() async throws -> TaskLockOptions {
        try Self.decode(TaskLockOptions.self, try await perform(try makeRequest(method: "GET", path: "/api/tasks/lock", body: nil)))
    }

    func localSeatStatus() async throws -> LocalSeatStatus {
        try Self.decode(LocalSeatStatus.self, try await perform(try makeRequest(method: "GET", path: "/api/seats/local-status", body: nil)))
    }

    func setSeatDisabled(_ name: String, disabled: Bool) async throws -> SeatSwitch {
        let body = try Self.encode(SeatSwitch(name: name, disabled: disabled))
        return try Self.decode(SeatSwitch.self, try await perform(try makeRequest(method: "PUT", path: "/api/seats/disabled", body: body)))
    }

    /// `PUT /api/dispatch`: off for `span`, or back on when `span` is nil.
    func setDispatch(off: Bool, span: DispatchSpan?) async throws -> DispatchState {
        let body = try Self.encode(DispatchSwitch(off: off, span: off ? span : nil))
        return try Self.decode(DispatchState.self, try await perform(try makeRequest(method: "PUT", path: "/api/dispatch", body: body)))
    }

    func createTask(_ task: CreateTaskRequest) async throws -> CreateTaskResponse {
        let body = try Self.encode(task)
        return try Self.decode(CreateTaskResponse.self, try await perform(try makeRequest(method: "POST", path: "/api/tasks", body: body)))
    }

    func tasks() async throws -> [TaskSummary] {
        try Self.decode(TaskList.self, try await perform(try makeRequest(method: "GET", path: "/api/tasks", body: nil))).tasks
    }

    /// `from`: also the entries since then, when older than the last 50 (a search result).
    func task(id: Int, from: Int64? = nil) async throws -> TaskDetail {
        try await taskRecord(id: id, from: from).detail
    }

    /// The same, with the bytes as heya sent them, for the phone to keep (`TaskRecords`).
    func taskRecord(id: Int, from: Int64? = nil) async throws -> (detail: TaskDetail, data: Data) {
        let path = "/api/tasks/\(id)" + (from.map { "?from=\(max(0, $0))" } ?? "")
        var request = try makeRequest(method: "GET", path: path, body: nil)
        request.setValue("ios", forHTTPHeaderField: "X-Heya-Task-Actions")
        let data = try await perform(request)
        return (try Self.decode(TaskDetail.self, data), data)
    }

    /// `GET /api/search`: the main chat as far back as heya keeps it and every task's whole timeline.
    func search(_ query: String) async throws -> SearchResult {
        var allowed = CharacterSet.urlQueryAllowed
        allowed.remove(charactersIn: "&+=?#")
        let q = query.addingPercentEncoding(withAllowedCharacters: allowed) ?? ""
        return try Self.decode(SearchResult.self, try await perform(try makeRequest(method: "GET", path: "/api/search?q=\(q)", body: nil)))
    }

    /// `POST /api/tasks/<id>/seen`: the owner has opened exactly this report. 204.
    func markTaskSeen(id: Int, report: String) async throws {
        let body = try Self.encode(["report": report])
        _ = try await perform(try makeRequest(method: "POST", path: "/api/tasks/\(id)/seen", body: body), accepting: [204])
    }

    /// `PUT /api/tasks/<id>/pin`: pins the task to the top of the list, or unpins it, for every device. 204;
    /// a heya from before it answers 404.
    func pinTask(id: Int, pinned: Bool) async throws {
        let body = try Self.encode(["pinned": pinned])
        _ = try await perform(try makeRequest(method: "PUT", path: "/api/tasks/\(id)/pin", body: body), accepting: [204])
    }

    /// `PUT /api/tasks/<id>/later`: keeps the task for later, under Later, or takes it out, for every device. 204;
    /// a server from before it answers 404.
    func laterTask(id: Int, later: Bool) async throws {
        let body = try Self.encode(["later": later])
        _ = try await perform(try makeRequest(method: "PUT", path: "/api/tasks/\(id)/later", body: body), accepting: [204])
    }

    /// `GET /api/highlights`: the 要事 page; a heya from before it answers 404.
    func highlights() async throws -> Highlights {
        try Self.decode(Highlights.self, try await perform(try makeRequest(method: "GET", path: "/api/highlights", body: nil)))
    }

    func recheckClaudeAlert() async throws {
        _ = try await perform(try makeRequest(method: "POST", path: "/api/highlights/recheck-claude", body: nil), accepting: [204])
    }

    /// `POST /api/highlights/dismiss`: the owner has seen this alert (「知道了」). 204, also when repeated; 404 when it is
    /// no alert. An alert message by its `eventId`, a task's scheduled run that flagged a problem  by its `ref`.
    func dismissHighlight(_ entry: HighlightEntry) async throws {
        let body = try entry.ref.map { try Self.encode(["ref": $0]) } ?? Self.encode(["eventId": entry.eventId])
        _ = try await perform(try makeRequest(method: "POST", path: "/api/highlights/dismiss", body: body), accepting: [204])
    }

    /// `reply`: the `ref` of the report the words answer; 409 `reply` when it is gone. `quote`: the part of it
    /// the owner selected.
    func sendTaskMessage(id: Int, clientId: String, text: String, attachments: [String]? = nil, reply: String? = nil,
                         quote: String? = nil, source: TaskMessageSource? = nil) async throws -> TaskMutation {
        try await taskMutation(id: id, action: "messages", body: Self.encode(TaskMessage(clientId: clientId, text: text, source: source,
                                                                                          attachments: attachments?.isEmpty == false ? attachments : nil,
                                                                                          reply: reply, quote: reply == nil ? nil : quote)))
    }

    func taskAction(id: Int, action: TaskAction) async throws -> TaskMutation {
        try await taskMutation(id: id, action: action.rawValue, body: Data("{}".utf8))
    }

    /// ■ in a task: stops this turn only; the task, its workspace and session stay, and its queue pauses.
    func undoTask(id: Int, offer: TaskUndo) async throws -> TaskMutation {
        struct Body: Encodable { let request: String; let revision: String; let confirmed: Bool; let mode: String }
        return try await taskMutation(id: id, action: "undo", body: JSONEncoder().encode(Body(request: offer.request ?? "", revision: offer.revision ?? "", confirmed: true, mode: offer.mode ?? "turn")))
    }

    func interruptTask(id: Int) async throws -> TaskMutation {
        try await taskMutation(id: id, action: "interrupt", body: Data("{}".utf8))
    }

    /// Moves an open task to another seat or tier before its next turn; 409 `task-state` once it ended.
    /// `meteredOk`: the owner confirmed a seat billed by use, for this task only; sent only when true.
    func switchTaskSeat(id: Int, seat: String, effort: String?, model: String? = nil, meteredOk: Bool = false) async throws -> TaskSeatSwitched {
        let body = try Self.encode(TaskSeatChange(seat: seat, effort: effort, model: model, meteredOk: meteredOk ? true : nil))
        return try Self.decode(TaskSeatSwitched.self, try await perform(try makeRequest(method: "PUT", path: "/api/tasks/\(id)/seat", body: body)))
    }

    /// Changes a task another computer runs exactly, on New task's model table; the Mac sends it there.
    /// `meteredOk`: only a metered account runs it there and the owner said yes; sent only when true.
    func switchTaskSelection(id: Int, selection: TaskSelection, meteredOk: Bool = false) async throws -> TaskSelectionSwitched {
        let body = try Self.encode(TaskSelectionChange(selection: selection, meteredOk: meteredOk ? true : nil))
        return try Self.decode(TaskSelectionSwitched.self, try await perform(try makeRequest(method: "PUT", path: "/api/tasks/\(id)/seat", body: body)))
    }

    /// Takes a queued message of the owner's back; 409 `sent` once it went in.
    func withdraw(queued id: Int64) async throws -> Withdrawn {
        try Self.decode(Withdrawn.self, try await perform(try makeRequest(method: "DELETE", path: "/api/queue/\(id)", body: nil)))
    }

    func resolveForwarded(id: String, action: String) async throws -> Withdrawn? {
        let body = try Self.encode(["id": id, "action": action])
        let data = try await perform(try makeRequest(method: "POST", path: "/api/outbox/resolve", body: body))
        return action == "drop" ? try Self.decode(Withdrawn.self, data) : nil
    }

    /// The daily review's to-dos; 403 `local-only` from a heya older than 2026-11-02.
    func todos() async throws -> TodoList {
        try Self.decode(TodoList.self, try await perform(try makeRequest(method: "GET", path: "/api/todos", body: nil)))
    }

    /// Closes a to-do with a note; 409 `closed` when it already was.
    func closeTodo(id: Int, note: String) async throws -> TodoItem {
        let body = try JSONEncoder().encode(["note": note])
        return try Self.decode(TodoClosed.self, try await perform(try makeRequest(method: "POST", path: "/api/todos/\(id)/close", body: body))).item
    }

    /// The feature modules heya has a service for (docs/design/app.md「功能模块」); [] from a heya without any,
    /// 404 from one older than 2026-11-04.
    func pluginNames() async throws -> [String] {
        try Self.decode(PluginList.self, try await perform(try makeRequest(method: "GET", path: "/api/plugins", body: nil))).plugins.map(\.name)
    }

    /// A feature's own service on the Mac, through heya: `path` is the service's ("/api/practice?limit=20").
    func plugin(_ name: String, method: String, path: String, body: Data?) async throws -> Data {
        guard path.hasPrefix("/") else { throw APIError.badRequest }
        let circle = (method == "GET" && path == "/api/circle?app=" + name) || (method == "POST" && ["/api/circle/profile", "/api/circle/prefs", "/api/circle/throw", "/api/circle/earn"].contains(path))
        // A feature's service may answer 201/202/204 (English's course builds answer 202).
        return try await perform(try makeRequest(method: method, path: circle ? path : "/api/plugins/" + Self.pathSegment(name) + path, body: body), accepting: [201, 202, 204]).data
    }

    /// research-use's reports, newest first; 404 `no-research` without a research home.
    func researchReports() async throws -> [ResearchReport] {
        try Self.decode(ResearchList.self, try await perform(try makeRequest(method: "GET", path: "/api/research", body: nil))).reports
    }

    /// The last daily check of the tool family on each Mac; 404 from a heya without it.
    func toolkit() async throws -> Toolkit {
        try Self.decode(Toolkit.self, try await perform(try makeRequest(method: "GET", path: "/api/toolkit", body: nil)))
    }

    /// One report with its body.
    func researchReport(slug: String) async throws -> ResearchReport {
        try Self.decode(ResearchOne.self, try await perform(try makeRequest(method: "GET", path: "/api/research/\(slug)", body: nil))).report
    }

    /// New research: a task researches the question up to its local preview; returns the task's number.
    func startResearch(question: String) async throws -> Int {
        let body = try Self.encode(["question": question])
        return try Self.decode(ResearchStarted.self, try await perform(try makeRequest(method: "POST", path: "/api/research", body: body))).id
    }

    /// Replaces a report's title, question and body; a published one goes back up on the site.
    func saveResearch(slug: String, title: String, question: String, body text: String) async throws -> ResearchSaved {
        let body = try Self.encode(["title": title, "question": question, "body": text])
        return try Self.decode(ResearchSaved.self, try await perform(Self.slow(try makeRequest(method: "PUT", path: "/api/research/\(slug)", body: body))))
    }

    /// Puts a draft on the site, no tweet.
    func publishResearch(slug: String) async throws -> ResearchPublished {
        try Self.decode(ResearchPublished.self, try await perform(Self.slow(try makeRequest(method: "POST", path: "/api/research/\(slug)/publish", body: nil))))
    }

    /// Takes a report off the site, keeping it as a draft.
    func unpublishResearch(slug: String) async throws -> ResearchTakedown {
        try Self.decode(ResearchTakedown.self, try await perform(Self.slow(try makeRequest(method: "POST", path: "/api/research/\(slug)/unpublish", body: nil))))
    }

    /// Deletes a report with its notes; a published one comes off the site.
    func deleteResearch(slug: String) async throws -> ResearchTakedown {
        try Self.decode(ResearchTakedown.self, try await perform(Self.slow(try makeRequest(method: "DELETE", path: "/api/research/\(slug)", body: nil))))
    }

    /// The research writes can deploy the site and check it for minutes; heya gives up at 4 min 40 s.
    private static func slow(_ request: URLRequest) -> URLRequest {
        var request = request
        request.timeoutInterval = 300
        return request
    }

    /// Unpauses the conversation (interrupting a turn under way) and sends what waits, in order.
    func sendNow(queued id: Int64) async throws {
        _ = try await perform(try makeRequest(method: "POST", path: "/api/queue/\(id)/now", body: Data("{}".utf8)))
    }

    private func taskMutation(id: Int, action: String, body: Data) async throws -> TaskMutation {
        let result = try await perform(try makeRequest(method: "POST", path: "/api/tasks/\(id)/\(action)", body: body), accepting: [409])
        let value = try Self.decode(TaskMutation.self, result.data)
        if result.status == 409, value.error != "task-state" { throw APIError.http(status: 409, code: value.error, retryAfter: nil) }
        guard result.status == 409 ? value.status != nil : (action == "messages" ? value.requestId != nil : value.status != nil) else { throw APIError.badResponse }
        return value
    }

    func memory(q: String = "", archived: Bool = false) async throws -> [MemoryCard] {
        var parts = URLComponents()
        parts.queryItems = archived ? [URLQueryItem(name: "archived", value: "1")] : (q.isEmpty ? [] : [URLQueryItem(name: "q", value: q)])
        let path = "/api/memory" + (parts.percentEncodedQuery.flatMap { $0.isEmpty ? nil : "?" + $0.replacingOccurrences(of: "+", with: "%2B") } ?? "")
        return try Self.decode(MemoryList.self, try await perform(try makeRequest(method: "GET", path: path, body: nil))).cards
    }

    func editMemory(id: Int, patch: MemoryPatch) async throws -> MemoryCard {
        try await memoryMutation(id: id, method: "PATCH", suffix: "", body: Self.encode(patch))
    }

    func archiveMemory(id: Int) async throws -> MemoryCard {
        try await memoryMutation(id: id, method: "DELETE", suffix: "", body: nil)
    }

    func restoreMemory(id: Int) async throws -> MemoryCard {
        try await memoryMutation(id: id, method: "POST", suffix: "/restore", body: Data("{}".utf8))
    }

    private func memoryMutation(id: Int, method: String, suffix: String, body: Data?) async throws -> MemoryCard {
        try Self.decode(MemoryResponse.self, try await perform(try makeRequest(method: method, path: "/api/memory/\(id)" + suffix, body: body))).card
    }

    func openTerminal(session: String) async throws -> URLSession.AsyncBytes {
        guard session == "main" || (session.hasPrefix("task:") && Int(session.dropFirst(5)).map { $0 > 0 } == true) else { throw APIError.badRequest }
        return try await openStream(path: "/api/terminal?session=" + session)
    }

    /// A task's real terminal: `GET /api/tasks/<id>/live`, watch (hc only shows) or control (raw keys, the phone's size).
    func openLive(task: Int, cols: Int, rows: Int, control: Bool) async throws -> URLSession.AsyncBytes {
        guard task > 0, (20...400).contains(cols), (5...200).contains(rows) else { throw APIError.badRequest }
        return try await openStream(path: "/api/tasks/\(task)/live?cols=\(cols)&rows=\(rows)&mode=\(control ? "control" : "watch")")
    }
    /// `keys`, `live/paste`, `live/input` or `live/resize`; all answer 204.
    func livePost(task: Int, action: String, body: [String: Any]) async throws {
        guard ["keys", "live/paste", "live/input", "live/resize"].contains(action), let data = try? JSONSerialization.data(withJSONObject: body) else { throw APIError.badRequest }
        let result = try await perform(try makeRequest(method: "POST", path: "/api/tasks/\(task)/\(action)", body: data), accepting: [204])
        guard result.status == 204 else { throw APIError.badResponse }
    }

    /// Opens `GET /api/events`. With `lastEventId` the server first replays what came after it.
    func openEvents(lastEventId: Int64?, onVersionAccepted: (@MainActor () -> Void)? = nil) async throws -> URLSession.AsyncBytes {
        try await checkAPIVersion()
        await onVersionAccepted?()
        return try await openStream(path: "/api/events", lastEventId: lastEventId)
    }

    func openStream(path: String, lastEventId: Int64? = nil) async throws -> URLSession.AsyncBytes {
        var request = try makeRequest(method: "GET", path: path, body: nil, accept: "text/event-stream")
        try await authorize(request)
        if let lastEventId { request.setValue(String(lastEventId), forHTTPHeaderField: "Last-Event-ID") }
        let bytes: URLSession.AsyncBytes
        let response: URLResponse
        do {
            (bytes, response) = try await streamSession.bytes(for: request, delegate: NoRedirects.shared)
        } catch {
            throw Self.mapTransport(error)
        }
        guard let http = response as? HTTPURLResponse else { throw APIError.badResponse }
        guard http.statusCode == 200 else {
            var body = Data()
            do {
                for try await byte in bytes {
                    body.append(byte)
                    if body.count >= 4096 { break }
                }
            } catch {}
            throw APIError.from(http, body: body)
        }
        return bytes
    }

    /// Card IDs go into the request path, so only plain ID characters are accepted.
    static func pathSegment(_ id: String) throws -> String {
        let allowed = Set("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_")
        guard !id.isEmpty, id.count <= 128, id.allSatisfy(allowed.contains) else { throw APIError.badRequest }
        return id
    }

    static func historyPath(before: Int64?, limit: Int?) -> String {
        var query: [String] = []
        if let before { query.append("before=\(before)") }
        if let limit { query.append("limit=\(limit)") }
        return "/api/history" + (query.isEmpty ? "" : "?" + query.joined(separator: "&"))
    }

    // MARK: Plumbing

    /// `path` is the request target exactly as it goes on the request line (query included); it is both
    /// appended to the base address and signed, so it must already be percent-encoded.
    func makeRequest(method: String, path: String, body: Data?, accept: String = "application/json",
                     contentType: String = "application/json", asDevice: Bool = true) throws -> URLRequest {
        guard path.hasPrefix("/"), let url = URL(string: baseURL.absoluteString + path),
              let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              parts.percentEncodedPath + (parts.percentEncodedQuery.map { "?" + $0 } ?? "") == path else {
            throw APIError.badRequest
        }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.setValue(accept, forHTTPHeaderField: "Accept")
        if let body {
            request.httpBody = body
            request.setValue(contentType, forHTTPHeaderField: "Content-Type")
        }
        let headers = try signer.headers(method: method, path: path, body: body, deviceId: asDevice ? deviceId : nil)
        for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
        if let network = NetworkHint.current() { request.setValue(network, forHTTPHeaderField: NetworkHint.header) }
        // The language Heya shows here: heya writes what it sends to be shown as it is in it. Not signed.
        request.setValue(L.language.rawValue, forHTTPHeaderField: "X-Heya-Lang")
        return request
    }

    private func perform(_ request: URLRequest, accepting extra: Set<Int> = []) async throws -> (status: Int, data: Data) {
        try await authorize(request)
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: request, delegate: NoRedirects.shared)
        } catch let error as URLError where error.code == .networkConnectionLost && request.httpMethod == "GET" {
            // The connection went before the answer (: heya restarting ends the relay session). A read goes once
            // more, signed afresh: heya may have taken the first nonce, and a second use of it is refused.
            guard let again = try? resigned(request) else { throw Self.mapTransport(error) }
            try await authorize(again)
            do {
                (data, response) = try await session.data(for: again, delegate: NoRedirects.shared)
            } catch {
                throw Self.mapTransport(error)
            }
        } catch {
            throw Self.mapTransport(error)
        }
        guard let http = response as? HTTPURLResponse else { throw APIError.badResponse }
        guard http.statusCode == 200 || extra.contains(http.statusCode) else { throw APIError.from(http, body: data) }
        return (http.statusCode, data)
    }

    /// `request` with new signature headers (timestamp, nonce), as `makeRequest` signs it.
    func resigned(_ request: URLRequest) throws -> URLRequest {
        guard let url = request.url, let method = request.httpMethod else { throw APIError.badRequest }
        let device = request.value(forHTTPHeaderField: HeyaSignature.Header.device)
        var again = request
        let headers = try signer.headers(method: method, path: RelayURLProtocol.target(of: url), body: request.httpBody, deviceId: device)
        for (name, value) in headers { again.setValue(value, forHTTPHeaderField: name) }
        return again
    }

    func perform(_ request: URLRequest) async throws -> Data {
        try await perform(request, accepting: []).data
    }

    private func submitCard(path: String, body: Data) async throws -> CardSubmitResult {
        let (status, data) = try await perform(try makeRequest(method: "POST", path: path, body: body), accepting: [409])
        let answer = try? JSONDecoder().decode(CardStatusBody.self, from: data)
        if status == 409 { return .conflict(status: answer?.status ?? "", text: answer?.text) }
        guard let decided = answer?.status else { throw APIError.badResponse }
        return .decided(status: decided)
    }

    private static func mapTransport(_ error: Error) -> Error {
        if error is CancellationError { return error }
        if let urlError = error as? URLError {
            return urlError.code == .cancelled ? CancellationError() : APIError.transport(urlError.code)
        }
        return APIError.transport(.unknown)
    }

    static func encode<T: Encodable>(_ value: T) throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.withoutEscapingSlashes, .sortedKeys]
        return try encoder.encode(value)
    }

    static func decode<T: Decodable>(_ type: T.Type, _ data: Data) throws -> T {
        do {
            return try JSONDecoder().decode(type, from: data)
        } catch {
            throw APIError.badResponse
        }
    }
}

/// Redirects are not followed: the request would carry the signature and the Access token to wherever it points.
/// Cloudflare Access sends a turned-away request to its login page this way; the app sees the redirect itself.
private final class NoRedirects: NSObject, URLSessionTaskDelegate {
    static let shared = NoRedirects()

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest) async -> URLRequest? {
        nil
    }
}

struct MessageRequest: Encodable {
    let clientId: String
    let text: String
    /// Omitted (not null) when absent, so a plain message is exactly what phase 1 sent.
    var quote: MessageQuote?
    /// Uploaded image IDs, in order; omitted when there are none.
    var attachments: [String]?
    /// The task report whose 「交给 heya」 command this click sends; heya reads the command from it.
    var handoff: MessageHandoff?
}

struct MessageHandoff: Encodable, Equatable {
    let task: Int
    let ref: String
}

/// `POST /api/attachments` answered 201.
struct UploadedAttachment: Equatable, Decodable {
    let id: String
    let mime: String?
    let size: Int?

    enum CodingKeys: String, CodingKey { case id, mime, size }

    init(id: String, mime: String? = nil, size: Int? = nil) {
        self.id = id
        self.mime = mime
        self.size = size
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        mime = c.lenient(String.self, .mime)
        size = c.integer(.size)
    }
}

struct ApprovalRequest: Encodable {
    let decision: String
    var reason: String?
}

/// One answer to one sub-question: `selected` or `text`; for a plan, `approve` (and `text` when not approving).
struct QuestionAnswer: Encodable, Equatable {
    let index: Int
    var selected: [Int]?
    var text: String?
    var approve: Bool?
    /// Uploaded pictures sent with an answer in words; left out when nil.
    var attachments: [String]? = nil
}

/// What answering a card came to.
enum CardSubmitResult: Equatable {
    /// 200: this request made the decision (or repeated it).
    case decided(status: String)
    /// 409: already decided elsewhere, expired, voided or ended; `status` is where it stands now, `text` (when the
    /// server sends it) the line of the decision that won.
    case conflict(status: String, text: String?)
}

private struct CardStatusBody: Decodable {
    let status: String?
    let text: String?
    enum CodingKeys: String, CodingKey { case status, text }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        status = c.lenient(String.self, .status)
        text = c.lenient(String.self, .text).flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 }
    }
}
