import SwiftUI
import XCTest
@testable import Heya

/// English's tab and the shell's word on the tasks while the owner practises.
final class FeatureShellTests: XCTestCase {
    /// English has a tab of its own, only when heya serves it; a feature in the Apps group stays there.
    @MainActor func testPlacement() async {
        XCTAssertEqual(EnglishFeature.feature.placement, .tab)
        let notes = HeyaFeature(name: "notes", title: "Notes", icon: "note", detail: "") { _ in AnyView(EmptyView()) }
        let list = [EnglishFeature.feature, notes]
        XCTAssertEqual(FeatureRegistry.tabs(["notes", "english"], in: list).map(\.name), ["english"])
        XCTAssertEqual(FeatureRegistry.appsGroup(["notes", "english"], in: list).map(\.name), ["notes"])
        XCTAssertTrue(FeatureRegistry.tabs(["notes"], in: list).isEmpty)

        let server = StubServer { request in
            request.target == "/api/plugins" ? .json(#"{"plugins":[{"name":"notes"},{"name":"english"}]}"#) : .error(404, "not-found")
        }
        let model = FeatureTabsModel(client: server.client())
        await model.apps.load()
        XCTAssertEqual(FeatureRegistry.tabs(model.apps.names).map(\.name), ["english"])
        XCTAssertTrue(FeatureRegistry.appsGroup(model.apps.names).isEmpty)
        let old = FeatureTabsModel(client: StubServer { _ in .error(404, "not-found") }.client())
        await old.apps.load()
        XCTAssertTrue(FeatureRegistry.tabs(old.apps.names).isEmpty)  // an old heya: no English tab
    }

    // MARK: The word on the tasks

    private func task(_ id: Int, report: String? = nil, waiting: Bool = false) -> TaskSummary {
        TaskSummary(id: id, title: "T\(id)", status: "idle", latestReportId: report, displayState: waiting ? "waiting" : "done", decide: waiting)
    }

    func testWatchCounts() {
        let start = Date(timeIntervalSince1970: 10_000)
        let before = [task(1, report: "r1"), task(2), task(3, waiting: true)]
        let lists = HomeLists.make(tasks: before, pending: [])
        XCTAssertEqual(FeatureWatch.headline(lists), "有 1 件等你定")
        XCTAssertEqual(FeatureWatch.headline(HomeLists.make(tasks: [task(1)], pending: [])), "现在没有等你的事")

        var watch = FeatureWatch(since: start, lists: lists, tasks: before)
        XCTAssertEqual(watch.phase, .entered)
        watch.hear(.started)
        XCTAssertEqual(watch.phase, .practising)
        XCTAssertFalse(watch.hasNews(lists: lists, tasks: before))
        XCTAssertEqual(watch.summary(now: start.addingTimeInterval(20), lists: lists, tasks: before), "练的这 1 分钟里：没有新回报，也没有新的事等你定")

        // Task 1 reported again, task 2 for the first time and now asks; task 3 still waits (not new).
        let after = [task(1, report: "r2"), task(2, report: "r3", waiting: true), task(3, waiting: true)]
        let now = HomeLists.make(tasks: after, pending: [])
        XCTAssertEqual(watch.newReports(after), 2)
        XCTAssertEqual(watch.newNeeds(now), 1)
        watch.hear(.finished(units: 4, seconds: 300))
        XCTAssertEqual(watch.phase, .finished)
        XCTAssertEqual(watch.summary(now: start.addingTimeInterval(7 * 60 + 30), lists: now, tasks: after), "练的这 7 分钟里：2 个任务有新回报，1 件等你定")
    }

    @MainActor func testTabsModel() async {
        let model = FeatureTabsModel(client: StubServer { _ in .error(404, "not-found") }.client())
        model.prepare(["english"])
        let context = try! XCTUnwrap(model.contexts["english"])
        XCTAssertFalse(context.stage.shown)
        let start = Date(timeIntervalSince1970: 50_000)
        let lists = HomeLists.make(tasks: [], pending: [])
        model.enter("english", lists: lists, tasks: [], now: start)
        XCTAssertTrue(context.stage.shown)
        context.tell(.started)  // what the page says reaches the watch
        XCTAssertEqual(model.watches["english"]?.phase, .practising)

        // A short visit with nothing new leaves no note.
        model.leave("english", lists: lists, tasks: [], now: start.addingTimeInterval(30))
        XCTAssertFalse(context.stage.shown)
        XCTAssertNil(model.leaveNote)

        // After a few minutes it says what came.
        model.enter("english", lists: lists, tasks: [], now: start)
        let tasks = [task(5, report: "r")]
        model.leave("english", lists: lists, tasks: tasks, now: start.addingTimeInterval(180))
        XCTAssertEqual(model.leaveNote, "练的这 3 分钟里：1 个任务有新回报，0 件等你定")

        // Going to look at what waits: no note on the way.
        model.enter("english", lists: lists, tasks: [], now: start)
        XCTAssertNil(model.leaveNote)
        model.quietLeave("english")
        model.leave("english", lists: lists, tasks: tasks, now: start.addingTimeInterval(180))
        XCTAssertNil(model.leaveNote)
    }

    /// In a round the bottom bar is put away, on that feature's tab only; it comes back on the page's way home, and
    /// stays away on coming back to a page still in its round.
    @MainActor func testBarAwayInARound() async {
        let model = FeatureTabsModel(client: StubServer { _ in .error(404, "not-found") }.client())
        model.prepare(["english"])
        let context = try! XCTUnwrap(model.contexts["english"])
        let lists = HomeLists.make(tasks: [], pending: [])
        model.enter("english", lists: lists, tasks: [])
        XCTAssertFalse(model.hidesBar(on: "english"))
        context.tell(.started)
        XCTAssertTrue(model.hidesBar(on: "english"))
        XCTAssertFalse(model.hidesBar(on: nil))  // Home, New task, Settings keep it

        // Gone to Home by the corner dot, and back: the page is still in its round.
        model.quietLeave("english")
        model.leave("english", lists: lists, tasks: [])
        XCTAssertFalse(model.hidesBar(on: nil))
        model.enter("english", lists: lists, tasks: [])
        XCTAssertTrue(model.hidesBar(on: "english"))

        // A finished round keeps it away (its page is still the round's); ✕ or 回到开始 brings it back.
        context.tell(.finished(units: 5, seconds: 300))
        XCTAssertTrue(model.hidesBar(on: "english"))
        context.tell(.home)
        XCTAssertFalse(model.hidesBar(on: "english"))
        XCTAssertEqual(model.watches["english"]?.phase, .finished)
    }

    /// Leaving a round half way: the line on top says what waits again, as on entering.
    func testHomeMidRound() {
        var watch = FeatureWatch(since: Date(), lists: HomeLists.make(tasks: [], pending: []), tasks: [])
        watch.hear(.started)
        watch.hear(.home)
        XCTAssertEqual(watch.phase, .entered)
    }
}
