import XCTest
import SwiftUI
@testable import Heya

/// Heya step 2: 「问你」, the plan, what runs after a task, pictures with an answer, Running.
final class HeyaStep2Tests: XCTestCase {
    func testPlanCompletionBurst() {
        let pending = TaskPlan.PlanStep(text: "准备", done: false)
        let done = TaskPlan.PlanStep(text: "准备", done: true)
        let finalPending = TaskPlan.PlanStep(text: "验收", done: false)
        let finalDone = TaskPlan.PlanStep(text: "验收", done: true)
        let dropped = TaskPlan.PlanStep(text: "准备", done: false, dropped: true)

        XCTAssertEqual(planCompletionBurstStep(previous: [done, finalPending], current: [done, finalDone], faint: false), 1)
        XCTAssertNil(planCompletionBurstStep(previous: [pending, finalPending], current: [done, finalPending], faint: false))
        XCTAssertEqual(planCompletionBurstStep(previous: [dropped, finalPending], current: [dropped, finalDone], faint: false), 1)
        XCTAssertNil(planCompletionBurstStep(previous: nil, current: [done, finalDone], faint: false))
        XCTAssertNil(planCompletionBurstStep(previous: [done, finalPending], current: [done, finalDone], faint: true))
        XCTAssertNil(planCompletionBurstStep(previous: [pending, finalDone], current: [dropped, finalDone], faint: false))
        XCTAssertNil(planCompletionBurstStep(previous: [done, finalDone], current: [done, finalDone], faint: false))
        XCTAssertNil(planCompletionBurstStep(previous: [pending, finalPending], current: [done, finalDone], faint: false))
    }

    @MainActor
    func testPlanAcceptanceView() throws {
        let plan = try APIClient.decode(TaskPlan.self, Data(#"""
        {"done":4,"total":4,"steps":[
          {"text":"命令通过","done":true,"acceptance":{"kind":"check","command":"npm test","output":"passed"}},
          {"text":"文件证据","done":true,"acceptance":{"kind":"evidence","path":"/tmp/proof.txt"}},
          {"text":"真机操作","done":true,"acceptance":{"kind":"unverified","reason":"需要真机"}},
          {"text":"旧数据","done":true}]}
        """#.utf8))
        XCTAssertEqual(plan.steps.map(\.checked), [true, true, true, true])
        XCTAssertEqual(plan.steps[2].acceptance?.detail, "没验: 需要真机")
        XCTAssertEqual(plan.steps[0].acceptance?.detail, "已验命令: npm test\npassed")
        XCTAssertEqual(plan.steps[1].acceptance?.detail, "证据文件: /tmp/proof.txt")
        XCTAssertNil(plan.steps[3].acceptance)
        XCTAssertEqual(plan.steps[2].displayText, "真机操作 · 没验: 需要真机")
        let view = PlanSteps(steps: plan.steps, faint: false).frame(width: 390)
        let renderer = ImageRenderer(content: view)
        XCTAssertNotNil(renderer.uiImage, "acceptance rows render offline including old steps")
        L.with(.en) {
            XCTAssertEqual(plan.steps[2].acceptance?.detail, "Unverified: 需要真机")
        }
    }

    func testQuestionPlanAndThenComeThrough() throws {
        let tasks = try APIClient.decode(TaskList.self, Data(#"""
        {"tasks":[
          {"id":1,"title":"问","status":"idle","displayState":"done","decide":true,"asks":true,"createdAt":1},
          {"id":2,"title":"定","status":"idle","displayState":"done","decide":true,"createdAt":2},
          {"id":3,"title":"做","status":"running","displayState":"working","createdAt":3,"plan":{"done":2,"total":5}},
          {"id":4,"title":"旧","status":"idle","displayState":"done","createdAt":4,"plan":"nonsense","then":[{"id":"x"}]}]}
        """#.utf8)).tasks
        let lists = HomeLists.make(tasks: tasks, pending: [])
        XCTAssertEqual(lists.needs.map(\.id), ["task:2", "task:1"], "a question waits in Needs you as a choice does, newer first")
        XCTAssertEqual(lists.needs[1].detail, "有问题问你")
        XCTAssertEqual(lists.needs[0].detail, "回报有事要你定")
        XCTAssertEqual(lists.needs.map(\.asks), [false, true], "the question's row says Question")
        XCTAssertEqual(tasks[2].plan?.fraction, "2/5")
        XCTAssertEqual(tasks[2].rowTag, "2/5 步")
        XCTAssertNil(tasks[3].plan, "what cannot be read is left out")
        XCTAssertEqual(tasks[3].then, [])
        XCTAssertNil(tasks[3].rowTag)
        let detail = try APIClient.decode(TaskDetail.self, Data(#"""
        {"task":{"id":3,"title":"做","status":"running","createdAt":3,"plan":{"done":1,"total":2,"steps":[{"text":"读规格","done":true},{"text":"改代码","done":false}]},
          "then":[{"id":9,"title":"接力上线"}]},"timeline":[]}
        """#.utf8))
        XCTAssertEqual(detail.task.plan?.steps.map(\.done), [true, false])
        XCTAssertEqual(detail.task.then, [TaskThen(id: 9, title: "接力上线")])
    }

    ///: called-off steps and the rounds before this plan come through; an old server's plan reads as before.
    func testDroppedStepsAndEarlierRounds() throws {
        let detail = try APIClient.decode(TaskDetail.self, Data(#"""
        {"task":{"id":5,"title":"重报","status":"idle","createdAt":5,"plan":{"done":1,"total":1,"dropped":1,
          "steps":[{"text":"查数据","done":true},{"text":"做网页","done":false,"dropped":true}],
          "earlier":[{"done":2,"total":2,"at":1,"steps":[{"text":"看图","done":true},{"text":"写分析","done":true}]},"nonsense"]}},"timeline":[]}
        """#.utf8))
        let plan = try XCTUnwrap(detail.task.plan)
        XCTAssertEqual(plan.dropped, 1)
        XCTAssertEqual(plan.steps.map(\.dropped), [false, true])
        XCTAssertEqual(plan.earlier.map(\.done), [2], "what cannot be read is left out")
        XCTAssertEqual(plan.earlier.first?.steps.map(\.text), ["看图", "写分析"])
        XCTAssertEqual(TaskPlan(done: 0, total: 0, dropped: 3).fraction, L.task.planDropped)
        XCTAssertEqual(TaskPlan(done: 2, total: 5).fraction, "2/5")
    }

    func testFailedTaskWithSomethingLeftRunningIsNotUnderway() throws {
        let tasks = try APIClient.decode(TaskList.self, Data(#"""
        {"tasks":[{"id":1,"title":"a","status":"idle","displayState":"error","createdAt":1,"background":[{"kind":"command","label":"x","startedAt":1}]},
                  {"id":2,"title":"b","status":"idle","displayState":"done","createdAt":2,"background":[{"kind":"command","label":"x","startedAt":1,"service":true}]}]}
        """#.utf8)).tasks
        XCTAssertFalse(tasks[0].underway, "an error is Needs you, as on the Mac")
        XCTAssertFalse(tasks[1].underway, "a service left up is done")
        XCTAssertEqual(HomeLists.make(tasks: tasks, pending: []).running.map(\.id), [])
    }

    func testAnswerWithPicturesEncodesThem() throws {
        let body = try APIClient.encode(QuestionAnswer(index: 0, attachments: ["a"]))
        XCTAssertEqual(String(data: body, encoding: .utf8), #"{"attachments":["a"],"index":0}"#)
        let plain = try APIClient.encode(QuestionAnswer(index: 0, text: "hi"))
        XCTAssertEqual(String(data: plain, encoding: .utf8), #"{"index":0,"text":"hi"}"#)
    }
}
