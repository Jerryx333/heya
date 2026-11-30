import XCTest
@testable import Heya

final class TaskOrderTests: XCTestCase {
    func testWorkOrdersAndSelfReasonDecode() throws {
        let task = try APIClient.decode(TaskSummary.self, Data(#"""
        {"id":949,"orders":[{"id":1,"version":2,"doing":"修复排序","risk":"high","body":"完整工作单","seat":"DeepSeek Flash","status":"fail","review":"pass"},"bad"],
         "handsoff":[{"at":1,"reason":"self-declared","detail":"执行失败"}]}
        """#.utf8))
        XCTAssertEqual(task.orders.count, 1)
        XCTAssertEqual(task.orders.first?.body, "完整工作单")
        XCTAssertEqual(task.orders.first?.version, 2)
        XCTAssertEqual(task.orders.first?.riskLabel, L.task.orderHigh)
        XCTAssertEqual(task.orders.first?.seat, "DeepSeek Flash")
        XCTAssertEqual(task.orders.first?.statusLabel, L.task.orderStatusFail)
        XCTAssertEqual(task.orders.first?.reviewLabel, L.task.orderReviewPass)
        let summary = try APIClient.decode(TaskSummary.self, Data(#"{"id":949,"orders":[{"id":1,"version":2,"doing":"修复排序","risk":"high"}]}"#.utf8))
        XCTAssertEqual(summary.orders.count, 1)
        XCTAssertNil(summary.orders.first?.body)
        XCTAssertNil(summary.orders.first?.seat)
        XCTAssertNil(summary.orders.first?.reviewLabel)
        XCTAssertEqual(task.handsoff.first?.detail, "执行失败")
        XCTAssertEqual(task.handsoff.first?.label, L.task.handsOffSelf)
        XCTAssertFalse(task.handsoff.first!.isInternal)
        let old = try APIClient.decode(TaskSummary.self, Data(#"{"id":1}"#.utf8))
        XCTAssertTrue(old.orders.isEmpty)
        XCTAssertTrue(old.handsoff.isEmpty)
    }

    func testInternalHandsoffReasonsAreHidden() throws {
        for reason in ["unknown", "error"] {
            let task = try APIClient.decode(TaskSummary.self, Data("""
            {"id":949,"handsoff":[{"at":1,"reason":"\(reason)","detail":"内部判断"}]}
            """.utf8))
            XCTAssertTrue(task.handsoff.first?.isInternal == true, "\(reason) must be internal")
        }
    }

    func testSwitchOffTakesNoLine() throws {
        let task = try APIClient.decode(TaskSummary.self, Data(#"""
        {"id":1295,"handsoff":[{"at":1,"reason":"switch-on","detail":""},{"at":2,"reason":"switch-off","detail":""}]}
        """#.utf8))
        XCTAssertTrue(task.handsoff.last!.isHidden)
        XCTAssertFalse(task.handsoff.first!.isHidden)
        XCTAssertFalse(task.handsoff.last!.isInternal)
    }
}
