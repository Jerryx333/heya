import XCTest
@testable import Heya

/// The open task page's buzz and sound: new words and the turn's end alert; opening, the kept record
/// turning into the read one, older pages and the owner's own words do not.
final class TaskAlertTests: XCTestCase {
    private func entry(_ kind: String, _ at: Int64, note: String? = nil) -> TaskTimelineEntry {
        TaskTimelineEntry(kind: kind, at: at, text: "x", note: note)
    }

    private func state(_ timeline: [TaskTimelineEntry], id: Int = 1, status: String = "running", display: String = "working",
                       stale: Bool = false, from: Int64? = nil) -> TaskAlertState {
        let task = TaskSummary(id: id, title: "T", status: status, displayState: display)
        return TaskAlertState(id: id, detail: TaskDetail(task: task, timeline: timeline), stale: stale, from: from)
    }

    func testNewReportAlerts() {
        let before = state([entry("heya", 1), entry("owner", 2)])
        XCTAssertEqual(state([entry("heya", 1), entry("owner", 2), entry("report", 3)]).alert(after: before), .message)
        XCTAssertEqual(state([entry("heya", 1), entry("review", 3)]).alert(after: before), .message)
    }

    func testOwnWordsAndAllowListDoNotAlert() {
        let before = state([entry("report", 5)])
        XCTAssertNil(state([entry("report", 5), entry("owner", 6)]).alert(after: before))
        XCTAssertNil(state([entry("report", 5), entry("heya", 7, note: "allow")]).alert(after: before))
    }

    func testOlderPageDoesNotAlert() {
        let before = state([entry("report", 10)])
        XCTAssertNil(state([entry("report", 2), entry("report", 10)]).alert(after: before))
    }

    func testOpeningAndKeptRecordDoNotAlert() {
        let nothing = TaskAlertState(id: 1, detail: nil, stale: false)
        let kept = state([entry("report", 1)], stale: true)
        let read = state([entry("report", 1), entry("report", 9)], status: "idle", display: "done")
        XCTAssertNil(read.alert(after: nothing))
        XCTAssertNil(read.alert(after: kept))
        XCTAssertNil(state([entry("report", 9)], id: 2).alert(after: state([])))
    }

    func testTurnEnd() {
        let before = state([entry("report", 1)])
        XCTAssertEqual(state([entry("report", 1)], status: "idle", display: "done").alert(after: before), .done)
        XCTAssertEqual(state([entry("report", 1), entry("report", 2)], status: "idle", display: "error").alert(after: before), .failed)
        XCTAssertEqual(state([entry("report", 1), entry("report", 2)], status: "idle", display: "done").alert(after: before), .message)
    }

    func testOneAlertForReportAndTurnEndInARow() {
        var watch = TaskAlertWatch()
        let t0 = Date(timeIntervalSince1970: 1000)
        XCTAssertNil(watch.see(state([entry("report", 1)]), now: t0))
        XCTAssertEqual(watch.see(state([entry("report", 1), entry("report", 2)]), now: t0.addingTimeInterval(3)), .message)
        XCTAssertNil(watch.see(state([entry("report", 1), entry("report", 2)], status: "idle", display: "done"), now: t0.addingTimeInterval(6)))
        // A later message alerts again.
        XCTAssertNil(watch.see(state([entry("report", 1), entry("report", 2)]), now: t0.addingTimeInterval(20)))
        XCTAssertEqual(watch.see(state([entry("report", 1), entry("report", 2), entry("report", 3)]), now: t0.addingTimeInterval(30)), .message)
    }

    /// A review written late about an old report comes in with the newest time when the owner reads further back.
    func testReadingFurtherBackDoesNotAlert() {
        let before = state([entry("report", 10)])
        XCTAssertNil(state([entry("review", 20), entry("report", 10)], from: 1).alert(after: before))
    }

    /// Stopping and closing are still at work: the turn ends when heya is done, and an error then still alerts.
    func testStoppingIsNotTheEnd() {
        var watch = TaskAlertWatch()
        let t0 = Date(timeIntervalSince1970: 1000)
        XCTAssertNil(watch.see(state([entry("report", 1)]), now: t0))
        XCTAssertNil(watch.see(state([entry("report", 1)], status: "closing", display: "working"), now: t0.addingTimeInterval(3)))
        XCTAssertEqual(watch.see(state([entry("report", 1), entry("report", 2)], status: "closed", display: "error"), now: t0.addingTimeInterval(6)), .failed)
        XCTAssertEqual(state([entry("report", 1)], status: "stopped", display: "done").alert(after: state([entry("report", 1)], status: "stopping", display: "working")), .done)
    }

    /// The owner closed or stopped it: the task winding down, even in an error, buzzes nothing; reopened, it does again.
    func testOwnersCloseIsHushed() {
        var watch = TaskAlertWatch()
        let t0 = Date(timeIntervalSince1970: 1000)
        XCTAssertNil(watch.see(state([entry("report", 1)]), now: t0))
        watch.hush()
        XCTAssertNil(watch.see(state([entry("report", 1)], status: "closing", display: "working"), now: t0.addingTimeInterval(3)))
        XCTAssertNil(watch.see(state([entry("report", 1), entry("heya", 2)], status: "closed", display: "done"), now: t0.addingTimeInterval(6)))
        XCTAssertNil(watch.see(state([entry("report", 1), entry("heya", 2)], status: "closed", display: "error"), now: t0.addingTimeInterval(9)))
        watch.hush(false)
        XCTAssertNil(watch.see(state([entry("report", 1), entry("heya", 2)]), now: t0.addingTimeInterval(20)))
        XCTAssertEqual(watch.see(state([entry("report", 1), entry("heya", 2), entry("report", 3)]), now: t0.addingTimeInterval(30)), .message)
    }

    /// Back from the background: what came while away is the baseline; the next new one alerts.
    func testBackFromBackgroundIsBaseline() {
        var watch = TaskAlertWatch()
        let t0 = Date(timeIntervalSince1970: 1000)
        XCTAssertNil(watch.see(state([entry("report", 1)]), now: t0))
        watch.rebase(state([entry("report", 1), entry("report", 2)]))
        XCTAssertNil(watch.see(state([entry("report", 1), entry("report", 2)]), now: t0.addingTimeInterval(60)))
        XCTAssertEqual(watch.see(state([entry("report", 1), entry("report", 2), entry("report", 3)]), now: t0.addingTimeInterval(63)), .message)
    }

    /// The page's model on real reads: a new report alerts once; reading further back and coming back from the
    /// background only set the baseline.
    @MainActor func testPanelModelReads() async throws {
        let server = StubServer()
        let lock = NSLock()
        var times: [Int] = [1]
        server.setHandler { _ in
            lock.lock(); defer { lock.unlock() }
            let entries = times.map { #"{"kind":"report","at":\#($0),"text":"x"}"# }.joined(separator: ",")
            return .json(#"{"task":{"id":3,"title":"T","status":"running","createdAt":1},"timeline":[\#(entries)]}"#)
        }
        let model = TaskPanelModel(client: server.client(), id: 3)
        await model.refresh()
        XCTAssertNil(model.buzz)
        lock.withLock { times = [1, 2] }
        await model.refresh()
        XCTAssertEqual(model.buzz?.kind, .message)
        let first = model.buzz
        // Further back: an old report's late review comes in with the newest time.
        model.from = 0
        lock.withLock { times = [0, 1, 2, 30] }
        await model.refresh()
        XCTAssertEqual(model.buzz, first)
        // Back from the background with something new: on the page already, no alert.
        model.rebaseAlerts()
        lock.withLock { times = [0, 1, 2, 30, 40] }
        await model.refresh()
        XCTAssertEqual(model.buzz, first)
    }
}
