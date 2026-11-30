import XCTest
@testable import Heya

/// A task read before opens on what this phone kept while heya is read behind it (：heya 重启、电脑忙的那几十秒，
/// 任务页整页空白转圈).
@MainActor
final class TaskRecordsTests: XCTestCase {
    private func folder() -> URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("task-records-" + UUID().uuidString, isDirectory: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: url) }
        return url
    }

    private func entry(_ at: Int, _ text: String, kind: String = "report") -> String {
        #"{"kind":"\#(kind)","at":\#(at),"text":"\#(text)","ref":"report:\#(at)"}"#
    }

    private func detail(_ id: Int, _ entries: [String], status: String = "idle") -> String {
        #"{"task":{"id":\#(id),"title":"任务 \#(id)","status":"\#(status)","createdAt":1000},"timeline":[\#(entries.joined(separator: ","))]}"#
    }

    private func waitUntil(_ what: String, _ done: () -> Bool) async {
        for _ in 0..<400 where !done() { try? await Task.sleep(nanoseconds: 5_000_000) }
        XCTAssertTrue(done(), what)
    }

    /// Acceptance 1: heya not answering, a task seen before shows its last record at once, no page-wide spinner;
    /// also after the App starts again (a new `TaskRecords` on the same folder).
    func testATaskSeenBeforeOpensAtOnceWhileHeyaHangs() async throws {
        let dir = folder()
        let first = detail(3, [entry(2000, "第一条"), entry(3000, "第二条")])
        let server = StubServer { _ in .json(first) }
        let seen = TaskPanelModel(client: server.client(), id: 3, records: TaskRecords(directory: dir))
        await seen.refresh()
        XCTAssertEqual(seen.detail?.timeline.count, 2)

        server.setHandler { _ in .silent() }
        let model = TaskPanelModel(client: server.client(), id: 3, records: TaskRecords(directory: dir))
        XCTAssertEqual(model.detail?.timeline.map(\.text), ["第一条", "第二条"], "shown before heya is asked")
        XCTAssertEqual(model.detail?.task.title, "任务 3")
        XCTAssertTrue(model.stale)
        XCTAssertEqual(model.staleLine, "正在更新…")
        XCTAssertTrue(model.updating, "stand-ins at the end while heya is read ")
        XCTAssertNil(model.alert)

        let reading = Task { await model.refresh() }
        await waitUntil("heya asked") { server.requests(to: "/api/tasks/3").count == 2 }
        XCTAssertEqual(model.detail?.timeline.map(\.text), ["第一条", "第二条"], "still there while heya hangs")
        reading.cancel()
    }

    /// Acceptance 2: heya back, the new entries come in after the kept ones, none twice, in order; then the quiet
    /// line goes. A refresh failing first says so quietly, not in red, and keeps the record.
    func testHeyaBackAddsTheNewEntriesOnceInOrder() async throws {
        let records = TaskRecords(directory: folder())
        let old = [entry(2000, "第一条"), entry(3000, "第二条", kind: "owner")]
        let server = StubServer { _ in .json(self.detail(3, old)) }
        await TaskPanelModel(client: server.client(), id: 3, records: records).refresh()

        server.setHandler { _ in .offline() }
        let model = TaskPanelModel(client: server.client(), id: 3, records: records)
        await model.refresh()
        XCTAssertEqual(model.detail?.timeline.count, 2, "heya not answering leaves the record")
        XCTAssertEqual(model.staleLine, "暂时连不上，先显示上次的记录。")
        XCTAssertFalse(model.updating, "a failed read says so in words, no stand-ins")
        XCTAssertNotNil(model.message)
        XCTAssertNil(model.alert, "said by the quiet line, not in red")

        server.setHandler { _ in .json(self.detail(3, old + [self.entry(4000, "第三条"), self.entry(5000, "第四条")], status: "running")) }
        await model.refresh()
        XCTAssertEqual(model.detail?.timeline.map(\.text), ["第一条", "第二条", "第三条", "第四条"])
        XCTAssertEqual(model.detail?.task.status, "running")
        XCTAssertFalse(model.stale)
        XCTAssertNil(model.staleLine)
        XCTAssertFalse(model.updating)
        XCTAssertNil(model.message, "the failed refresh's line goes")
        XCTAssertEqual(records.detail(3)?.timeline.count, 4, "the newer record is kept")

        // A failure after heya answered is the red line, as before.
        server.setHandler { _ in .offline() }
        await model.refresh()
        XCTAssertNil(model.staleLine)
        XCTAssertNotNil(model.alert)
    }

    /// Acceptance 3: a task never read here shows the spinner as before (no detail, nothing said yet).
    func testATaskNeverSeenStillLoads() {
        let records = TaskRecords(directory: folder())
        let model = TaskPanelModel(client: StubServer { _ in .silent() }.client(), id: 9, records: records)
        XCTAssertNil(model.detail)
        XCTAssertFalse(model.stale)
        XCTAssertNil(model.staleLine)
        XCTAssertNil(model.message)
    }

    /// A task gone (404) is forgotten here too; one read from a search result's time (`from`) is not kept.
    func testAGoneTaskIsForgottenAndAPartReadIsNotKept() async {
        let records = TaskRecords(directory: folder())
        let server = StubServer { _ in .json(self.detail(3, [self.entry(2000, "全部")])) }
        await TaskPanelModel(client: server.client(), id: 3, records: records).refresh()

        server.setHandler { _ in .json(self.detail(3, [self.entry(1000, "从这开始")])) }
        let part = TaskPanelModel(client: server.client(), id: 3, records: records)
        part.from = 1000
        await part.refresh()
        XCTAssertEqual(records.detail(3)?.timeline.map(\.text), ["全部"])

        server.setHandler { _ in .error(404, "not-found") }
        let gone = TaskPanelModel(client: server.client(), id: 3, records: records)
        await gone.refresh()
        XCTAssertNil(gone.detail)
        XCTAssertEqual(gone.alert, "这个任务已经不存在。")
        XCTAssertNil(records.detail(3))
        XCTAssertNil(TaskRecords(directory: nil).detail(3))
    }

    func testForwardedActionConflictsKeepTheTaskRecord() async {
        let records = TaskRecords(directory: folder())
        let server = StubServer { _ in .json(self.detail(3, [self.entry(2000, "全部")])) }
        let model = TaskPanelModel(client: server.client(), id: 3, records: records)
        await model.refresh()
        let action = TaskActivityAction(id: "withdraw", label: "撤回", method: "POST",
                                        path: "/api/outbox/resolve", body: nil, messageId: "abcdefghijklmno1")
        for (status, code, text) in [
            (409, "sent", L.task.alreadySent),
            (409, "dependent", L.task.withdrawDependent),
            (404, "not-found", L.api.httpError(404)),
        ] {
            server.setHandler { _ in .error(status, code) }
            let result = await model.resolveDelivery(action)
            XCTAssertNil(result)
            XCTAssertEqual(model.alert, text)
            XCTAssertEqual(model.detail?.timeline.map(\.text), ["全部"])
            XCTAssertNotNil(records.detail(3))
        }
    }

    /// Kept small: the newest 200 entries of a task, at most 40 tasks, the ones read longest ago going first;
    /// fields this App does not know stay in what is kept.
    func testLimits() throws {
        var clock = Date(timeIntervalSince1970: 1_800_000_000)
        let dir = folder()
        let records = TaskRecords(directory: dir) { clock }
        let many = (1...250).map { entry($0 * 10, "第\($0)条") }
        let long = detail(1, many).replacingOccurrences(of: #""createdAt":1000"#, with: #""createdAt":1000,"future":"x""#)
        records.keep(1, data: Data(long.utf8))
        let kept = try XCTUnwrap(records.detail(1))
        XCTAssertEqual(kept.timeline.count, TaskRecords.maxEntries)
        XCTAssertEqual(kept.timeline.first?.text, "第51条")
        XCTAssertEqual(kept.timeline.last?.text, "第250条")
        let raw = try String(contentsOf: dir.appendingPathComponent("1.json"), encoding: .utf8)
        XCTAssertTrue(raw.contains("future"))

        for id in 2...(TaskRecords.maxTasks + 2) {
            clock += 60
            records.keep(id, data: Data(detail(id, [entry(1, "x")]).utf8))
        }
        XCTAssertEqual(records.kept.count, TaskRecords.maxTasks)
        XCTAssertFalse(records.kept.contains(1))
        XCTAssertFalse(records.kept.contains(2))
        XCTAssertEqual(records.kept.first, TaskRecords.maxTasks + 2)
        XCTAssertNil(TaskRecords(directory: dir).detail(1), "gone from disk too")

        // Reading counts as use: task 3, read now, outlives one more kept after it.
        clock += 60
        XCTAssertNotNil(records.detail(3))
        clock += 60
        records.keep(100, data: Data(detail(100, [entry(1, "x")]).utf8))
        XCTAssertTrue(records.kept.contains(3))
        XCTAssertFalse(records.kept.contains(4), "the one read longest ago went")

        // One entry still past the per-task cap: not kept, the record before stays.
        records.keep(5, data: Data(detail(5, [entry(1, String(repeating: "长", count: TaskRecords.maxTaskBytes))]).utf8))
        XCTAssertEqual(records.detail(5)?.timeline.first?.text, "x")

        // The page's polling sends the same again: nothing written.
        let path = dir.appendingPathComponent("6.json").path
        let same = Data(detail(6, [entry(1, "x")]).utf8)
        records.keep(6, data: same)
        try FileManager.default.removeItem(atPath: path)
        records.keep(6, data: same)
        XCTAssertFalse(FileManager.default.fileExists(atPath: path), "unchanged, not written again")

        // Not a task, or another task's: nothing kept.
        records.keep(99, data: Data("<html>".utf8))
        records.keep(98, data: Data(detail(7, []).utf8))
        XCTAssertNil(records.detail(99))
        XCTAssertNil(records.detail(98))

        records.forgetAll()
        XCTAssertEqual(records.kept, [])
        XCTAssertNil(records.detail(5))
        XCTAssertFalse(FileManager.default.fileExists(atPath: dir.path))
    }
}
