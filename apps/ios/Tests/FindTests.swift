import XCTest
@testable import Heya

final class FindTests: XCTestCase {
    private func entry(_ kind: String, _ text: String, at: Int64) -> TaskTimelineEntry {
        TaskTimelineEntry(kind: kind, at: at, text: text)
    }

    func testEveryWordMustMatchIgnoringCase() {
        let terms = Find.terms("  Heya  搜索 ")
        XCTAssertEqual(terms, ["heya", "搜索"])
        XCTAssertTrue(Find.matches("给 heya 加搜索", terms))
        XCTAssertFalse(Find.matches("给 Heya 加按钮", terms))
        XCTAssertFalse(Find.matches("anything", []))
    }

    func testOldClosedTitleOutsideListOpensTaskNotTimeline() throws {
        let data = Data(#"{"kind":"task","task":91,"title":"归档 needle","status":"closed","dir":"archive","at":1000,"who":"title","text":"归档 needle"}"#.utf8)
        let hit = try JSONDecoder().decode(SearchHit.self, from: data)
        let result = Find.results(query: "needle", scope: .all, place: nil, tasks: [], chat: [], timeline: nil, remote: [hit])
        XCTAssertEqual(result.hits.map(\.target), [.task(91)])
        XCTAssertEqual(result.hits.first?.who, "已关闭的任务")
        XCTAssertTrue(Find.remoteHits([hit], ["needle"], here: .task(id: 91, title: nil)).isEmpty)
        let duplicate = Find.results(query: "needle", scope: .all, place: nil,
                                     tasks: [TaskSummary(id: 91, title: "归档 needle", status: "closed")],
                                     chat: [], timeline: nil, remote: [hit])
        XCTAssertEqual(duplicate.hits.count, 1)
        XCTAssertEqual(Find.remoteTitles([hit], ["archive"]).first?.place, "#91 · archive")
    }

    func testStoppedTitlesUseClosedLabelLocallyAndRemotely() {
        let task = TaskSummary(id: 91, title: "needle", status: "stopped")
        let hit = SearchHit(kind: "task", task: 91, title: "needle", status: "stopped", at: 100, who: "title", text: "needle")
        XCTAssertEqual(Find.titleHits([task], ["needle"]).first?.who, "已关闭的任务")
        XCTAssertEqual(Find.remoteTitles([hit], ["needle"]).first?.who, "已关闭的任务")
    }

    func testLiveTitleStateAndTimeWinOverRemote() {
        for status in ["idle", "closed", "stopped"] {
            let tasks = [TaskSummary(id: 91, title: "needle", status: status, createdAt: 100, reportedAt: 200),
                         TaskSummary(id: 92, title: "needle", status: "idle", createdAt: 300)]
            let hit = SearchHit(kind: "task", task: 91, title: "needle", status: status == "idle" ? "closed" : "idle", at: 9000, who: "title", text: "needle")
            let before = Find.results(query: "needle", scope: .all, place: nil, tasks: tasks, chat: [], timeline: nil)
            let after = Find.results(query: "needle", scope: .all, place: nil, tasks: tasks, chat: [], timeline: nil, remote: [hit])
            XCTAssertEqual(after, before)
            // Remote-only title match still takes the loaded task's live state/time.
            let remote = Find.remoteTitles([hit], ["needle"], tasks: tasks)
            XCTAssertEqual(remote.first?.at, 200)
            XCTAssertEqual(remote.first?.who, status == "idle" ? "任务" : "已关闭的任务")
        }
    }

    func testTitleNumberRequiresWholeTerm() {
        let tasks = [TaskSummary(id: 852, title: "archive", status: "idle", dir: "project")]
        for query in ["#", "8", "85", "#85", "x852", "8520"] {
            XCTAssertTrue(Find.titleHits(tasks, Find.terms(query)).isEmpty, query)
        }
        for query in ["852", "#852", "#852 project"] {
            XCTAssertEqual(Find.titleHits(tasks, Find.terms(query)).map(\.target), [.task(852)], query)
        }
    }

    func testSnippetCutsAroundTheFirstMatchAndMarksIt() {
        let text = String(repeating: "a", count: 80) + " needle " + String(repeating: "b", count: 200)
        let snippet = Find.snippet(text, ["needle"])
        XCTAssertTrue(snippet.hasPrefix("…"))
        XCTAssertTrue(snippet.hasSuffix("…"))
        XCTAssertTrue(snippet.contains("needle"))
        let marks = Find.marks(snippet, ["needle"])
        XCTAssertEqual(marks.count, 1)
        XCTAssertEqual(String(Array(snippet)[marks[0]]), "needle")
        XCTAssertEqual(Find.snippet("short\nline", ["line"]), "short line")
    }

    func testTaskHereNewestFirstThenAllWhenNothingHere() {
        let timeline = [entry("heya", "先查 iOS 搜索", at: 1), entry("owner", "按你的建议做", at: 2), entry("report", "搜索做好了", at: 3)]
        let here = Find.results(query: "搜索", scope: .here, place: .task(id: 7, title: "加搜索"), tasks: [], chat: [], timeline: timeline)
        XCTAssertFalse(here.wider)
        XCTAssertEqual(here.hits.map(\.target), [.taskEntry(task: 7, index: 2), .taskEntry(task: 7, index: 0)])
        XCTAssertEqual(here.hits.map(\.who), ["回报", "Heya"])
        XCTAssertNil(here.hits[0].place)

        let none = Find.results(query: "没有的词", scope: .here, place: .task(id: 7, title: nil), tasks: [], chat: [], timeline: timeline)
        XCTAssertTrue(none.wider)
        XCTAssertTrue(none.hits.isEmpty)
    }

    func testAllFindsTitlesByNumberAndLabelsTheTaskShown() {
        let tasks = [TaskSummary(id: 240, title: "Heya 手机端能否搜索", status: "running"), TaskSummary(id: 12, title: "别的", status: "closed")]
        let byNumber = Find.results(query: "#240", scope: .all, place: nil, tasks: tasks, chat: [], timeline: nil)
        XCTAssertEqual(byNumber.hits.map(\.target), [.task(240)])
        XCTAssertEqual(byNumber.hits.first?.place, "#240")

        let all = Find.results(query: "别的", scope: .all, place: .task(id: 240, title: "Heya 手机端能否搜索"), tasks: tasks, chat: [],
                               timeline: [entry("owner", "还有别的吗", at: 5)])
        XCTAssertEqual(all.hits.map(\.who), ["已关闭的任务", "你"])
        XCTAssertEqual(all.hits.last?.place, "任务 #240 · Heya 手机端能否搜索")
    }

    func testAllFindsATaskByItsFolder() {
        let tasks = [TaskSummary(id: 13, title: "整理周报", status: "running", dir: "/Users/example/code/react-h5-app")]
        let byFolder = Find.results(query: "h5-app", scope: .all, place: nil, tasks: tasks, chat: [], timeline: nil)
        XCTAssertEqual(byFolder.hits.map(\.target), [.task(13)])
        XCTAssertEqual(byFolder.hits.first?.place, "#13 · react-h5-app")
        let byTitle = Find.results(query: "周报", scope: .all, place: nil, tasks: tasks, chat: [], timeline: nil)
        XCTAssertEqual(byTitle.hits.first?.place, "#13")
    }

    // heya's hits: merged with what is loaded, each once, newest first; in a task only that task's.
    func testHeyasHitsMergeWithWhatIsLoaded() {
        let timeline = [entry("report", "Bark 关掉了", at: 30)]
        let remote = [
            SearchHit(kind: "task", task: 7, title: "加搜索", at: 30, who: "report", text: "Bark 关掉了"),
            SearchHit(kind: "task", task: 13, title: "整理周报", at: 20, who: "heya", text: "周报里写了 Bark"),
            SearchHit(kind: "chat", id: 4, at: 10, who: "owner", text: "很早以前问过 Bark"),
        ]
        let here = Find.results(query: "bark", scope: .here, place: .task(id: 7, title: "加搜索"), tasks: [], chat: [],
                                timeline: timeline, remote: remote)
        XCTAssertEqual(here.hits.map(\.target), [.taskEntry(task: 7, index: 0)], "the loaded copy, once; no other task's")

        let all = Find.results(query: "bark", scope: .all, place: .task(id: 7, title: "加搜索"), tasks: [], chat: [],
                               timeline: timeline, remote: remote)
        XCTAssertEqual(all.hits.map(\.target), [.taskEntry(task: 7, index: 0), .taskAt(task: 13, at: 20, kind: "heya"), .chatEvent(4, folded: true)])
        XCTAssertEqual(all.hits.map(\.place), ["任务 #7 · 加搜索", "任务 #13 · 整理周报", "完整记录"])
        XCTAssertEqual(all.hits.map(\.who), ["回报", "Heya", "你"])
    }

    func testASpotByTimeFindsItsEntry() {
        let timeline = [entry("heya", "a", at: 1), entry("report", "b", at: 2)]
        XCTAssertEqual(FindSpot(task: 1, at: 2, kind: "report").index(in: timeline), 1)
        XCTAssertNil(FindSpot(task: 1, at: 2, kind: "heya").index(in: timeline))
        XCTAssertEqual(FindSpot(task: 1, index: 0).index(in: timeline), 0)
        XCTAssertNil(FindSpot(task: 1, index: 5).index(in: timeline))
    }
}
