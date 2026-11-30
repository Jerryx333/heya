import XCTest
@testable import Heya

/// Tasks pinned to the top of the list, shared with the Mac through heya.
final class PinTests: XCTestCase {
    func testPinnedOpenTasksListFirst() throws {
        let tasks = try APIClient.decode(TaskList.self, Data(#"""
        {"tasks":[
          {"id":1,"title":"a","status":"running","createdAt":30},
          {"id":2,"title":"b","status":"idle","createdAt":5,"pinned":true},
          {"id":3,"title":"c","status":"idle","displayState":"waiting","createdAt":20},
          {"id":4,"title":"d","status":"closed","createdAt":40,"pinned":true},
          {"id":5,"title":"e","status":"idle","createdAt":1}]}
        """#.utf8)).tasks
        XCTAssertFalse(tasks[0].pinned, "an older server says nothing: not pinned")
        let lists = HomeLists.make(tasks: tasks, pending: [])
        XCTAssertEqual(lists.open.map(\.id), [2, 3, 1, 5], "pinned above even what waits on the owner")
        XCTAssertEqual(lists.closed.map(\.id), [4], "a closed one lists only under Closed")
        XCTAssertFalse(tasks[3].pinnedOpen)
        XCTAssertTrue(tasks[2].listsBefore(tasks[1]), "elsewhere (Needs you, the widget) the order is as before")
    }

    /// Date created chosen: Running, Done and Closed list by start, the pinned still first;
    /// Needs you and New reports stay by what moved last.
    func testListsByStartWhenChosen() throws {
        let tasks = try APIClient.decode(TaskList.self, Data(#"""
        {"tasks":[
          {"id":40,"title":"a","status":"running","createdAt":900},
          {"id":12,"title":"b","status":"running","createdAt":100,"reportedAt":990},
          {"id":30,"title":"c","status":"idle","displayState":"done","createdAt":800,"reportedAt":810},
          {"id":10,"title":"d","status":"idle","displayState":"done","createdAt":50,"reportedAt":980},
          {"id":5,"title":"e","status":"idle","displayState":"done","createdAt":10,"reportedAt":300,"pinned":true},
          {"id":21,"title":"f","status":"idle","displayState":"done","createdAt":200,"reportedAt":985,"unseen":true},
          {"id":33,"title":"g","status":"idle","displayState":"done","createdAt":850,"reportedAt":860,"unseen":true},
          {"id":22,"title":"h","status":"idle","displayState":"waiting","createdAt":150,"reportedAt":995},
          {"id":34,"title":"i","status":"idle","displayState":"waiting","createdAt":870,"reportedAt":880},
          {"id":8,"title":"j","status":"closed","createdAt":700,"reportedAt":710},
          {"id":3,"title":"k","status":"closed","createdAt":5,"reportedAt":970}]}
        """#.utf8)).tasks
        let recent = HomeLists.make(tasks: tasks, pending: [])
        XCTAssertEqual(recent.running.map(\.id), [12, 40])
        XCTAssertEqual(recent.done.map(\.id), [5, 22, 34, 21, 33, 10, 30])
        XCTAssertEqual(recent.closed.map(\.id), [3, 8])
        XCTAssertEqual(recent, HomeLists.make(tasks: tasks, pending: [], sort: .recent))

        let created = HomeLists.make(tasks: tasks, pending: [], sort: .created)
        XCTAssertEqual(created.running.map(\.id), [40, 12])
        XCTAssertEqual(created.done.map(\.id), [5, 34, 33, 30, 21, 22, 10], "by start, the pinned first")
        XCTAssertEqual(created.closed.map(\.id), [8, 3])
        XCTAssertEqual(created.needs, recent.needs, "Needs you as before")
        XCTAssertEqual(created.needs.map(\.id), ["task:22", "task:34"])
        XCTAssertEqual(created.reports.map(\.id), [21, 33], "New reports as before")
        XCTAssertEqual(TaskSort(rawValue: "bogus") ?? .recent, .recent)
    }

    func testPinTaskSendsThePin() async throws {
        let server = StubServer { _ in StubResponse(status: 204) }
        try await server.client().pinTask(id: 7, pinned: true)
        try await server.client().pinTask(id: 7, pinned: false)
        let sent = server.requests(to: "/api/tasks/7/pin")
        XCTAssertEqual(sent.map(\.method), ["PUT", "PUT"])
        XCTAssertEqual(sent.map { $0.json?["pinned"] as? Bool }, [true, false])
    }

    /// Kept for later: open and resting or closed, under Later, out of Done and Closed; one running stays in
    /// Running, one errored in Needs you.
    func testLaterTasksListUnderLater() throws {
        let tasks = try APIClient.decode(TaskList.self, Data(#"""
        {"tasks":[
          {"id":1,"title":"a","status":"running","createdAt":30,"later":true},
          {"id":2,"title":"b","status":"idle","displayState":"done","createdAt":20,"later":true},
          {"id":3,"title":"c","status":"idle","displayState":"done","createdAt":25},
          {"id":4,"title":"d","status":"closed","createdAt":40,"later":true},
          {"id":5,"title":"e","status":"closed","createdAt":10},
          {"id":6,"title":"f","status":"idle","displayState":"error","createdAt":5,"later":true}]}
        """#.utf8)).tasks
        XCTAssertFalse(tasks[2].later, "an older server says nothing: not kept for later")
        let lists = HomeLists.make(tasks: tasks, pending: [])
        XCTAssertEqual(lists.running.map(\.id), [1], "running stays in Running")
        XCTAssertEqual(lists.done.map(\.id), [3])
        XCTAssertEqual(lists.later.map(\.id), [4, 2], "open and closed together, by what moved last")
        XCTAssertEqual(lists.closed.map(\.id), [5])
        XCTAssertEqual(lists.needs.map(\.task), [6], "an error waits in Needs you")
    }
}
