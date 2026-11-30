import XCTest
@testable import Heya

/// The home-screen widget: what it counts and lists, and the `heya://task/<id>` links its rows open.
@MainActor
final class WidgetTests: XCTestCase {
    func testWhatNeedsTheOwnerComesFirstThenReportsThenRunning() throws {
        let tasks = try JSONDecoder().decode(TaskList.self, from: Data(#"""
            {"tasks":[{"id":1,"title":"closed","status":"closed","displayState":"done"},
                      {"id":2,"title":"standing by","status":"idle","displayState":"done"},
                      {"id":3,"title":"running","status":"running","displayState":"working","step":{"summary":"跑测试","at":1}},
                      {"id":4,"title":"","status":"idle","displayState":"done","background":[{"label":"tsc","startedAt":1}]},
                      {"id":5,"title":"report","status":"idle","displayState":"done","latestReport":"task:5:2","unseen":true},
                      {"id":6,"title":"waiting","status":"running","displayState":"waiting"},
                      {"id":7,"title":"asks","status":"running","displayState":"working"}]}
            """#.utf8)).tasks
        let pending = try JSONDecoder().decode(PendingList.self, from: Data(#"""
            {"items":[{"target":"question","id":"q","index":0,"task":7,"question":{"id":"q","index":0,"kind":"ask","item":{"question":"选哪个？","options":[]}}},
                      {"target":"approval","id":"b","approval":{"id":"b","tool":"Bash","preview":"ls"}}]}
            """#.utf8)).items
        let now = Date(timeIntervalSince1970: 1000)
        let snapshot = WidgetSnapshot.make(tasks: tasks, pending: pending, now: now)

        XCTAssertEqual(snapshot.needs, 3, "the task's question, heya's own card, the waiting task")
        XCTAssertEqual(snapshot.reports, 1)
        XCTAssertEqual(snapshot.running, 3, "a task that left a command running counts; one asking the owner too")
        XCTAssertEqual(snapshot.rows.map(\.kind), [.needs, .needs, .needs, .report, .running, .running])
        XCTAssertEqual(snapshot.rows.map(\.task), [7, nil, 6, 5, 4, 3], "a task listed above is not listed again as running; running ones in the home page's order")
        XCTAssertEqual(snapshot.rows[0].detail, "选哪个？")
        XCTAssertEqual(snapshot.rows[5].detail, "跑测试")
        XCTAssertEqual(snapshot.rows[4].title, "任务 #4", "an untitled task by its number")
        XCTAssertEqual(snapshot.at, now)

        let many = (1...20).map { TaskSummary(id: $0, title: "t\($0)", status: "running", displayState: "working") }
        XCTAssertEqual(WidgetSnapshot.make(tasks: many, pending: [], now: now).rows.count, WidgetSnapshot.maxRows)
        XCTAssertEqual(WidgetSnapshot.make(tasks: many, pending: [], now: now).running, 20)

        let empty = WidgetSnapshot.make(tasks: [], pending: [], now: now)
        XCTAssertEqual([empty.needs, empty.reports, empty.running, empty.rows.count], [0, 0, 0, 0])
        XCTAssertEqual(try JSONDecoder().decode(WidgetSnapshot.self, from: JSONEncoder().encode(snapshot)), snapshot, "the cache reads back")
    }

    func testWhichTaskLinksCount() {
        XCTAssertEqual(WidgetLink.url(task: 13).absoluteString, "heya://task/13")
        func parse(_ text: String) -> Int? { URL(string: text).flatMap(WidgetLink.task) }
        XCTAssertEqual(parse("heya://task/13"), 13)
        XCTAssertEqual(parse("HEYA://Task/13/"), 13)
        for odd in ["heya://task/", "heya://task", "heya://task/0", "heya://task/-1", "heya://task/013", "heya://task/1x", "heya://task/1/2",
                    "heya://task/1?x=1", "heya://task/1#a", "heya://approval/13", "https://task/13", "heya://u@task/1", "heya://task:80/1"] {
            XCTAssertNil(parse(odd), odd)
        }
        XCTAssertNil(DeepLink.parse(URL(string: "heya://task/13")!), "Bark's links stay as they were")
    }

}
