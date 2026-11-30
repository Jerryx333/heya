import XCTest
@testable import Heya

private let seatsFixture = #"{"seats":[{"name":"a","label":"A","adapter":"claude","model":null,"effort":null,"cost":"paid","private":true,"canMain":true,"canLead":true,"local":false,"future":42},{"name":"x","label":"X","adapter":"codex","model":"example","effort":"high","cost":"paid","private":true,"canMain":true,"canLead":true,"local":true}],"main":{"seat":"a","label":"A","model":null,"effort":"medium","future":true},"roles":{"write":["a"],"review":[],"draft":[]},"future":{}}"#

@MainActor
final class SeatsTests: XCTestCase {
    func testDecodingNullAndUnknownFields() throws {
        let response = try JSONDecoder().decode(SeatsResponse.self, from: Data(seatsFixture.utf8))
        XCTAssertNil(response.seats[0].model)
        XCTAssertNil(response.seats[0].effort)
        XCTAssertNil(response.main?.model)
        XCTAssertEqual(response.seats[1].local, true)
        let empty = try JSONDecoder().decode(SeatsResponse.self, from: Data(#"{"seats":[],"main":null,"roles":{"write":[],"review":[],"draft":[]},"unknown":true}"#.utf8))
        XCTAssertNil(empty.main)
        let nullMainFields = try JSONDecoder().decode(MainSeat.self, from: Data(#"{"seat":"a","label":"A","model":null,"effort":null}"#.utf8))
        XCTAssertNil(nullMainFields.effort)
        let local = try JSONDecoder().decode(LocalSeatStatus.self, from: Data(#"{"seats":[{"name":"x","state":"future-state","unknown":1}],"unknown":true}"#.utf8))
        XCTAssertEqual(local.seats.first?.state, "future-state")
    }

    /// New task's 电脑: the list, what each says, the pick on the request, and why a start was refused.
    func testNewTaskComputer() async throws {
        let list = #"{"computers":[{"id":"d_b","name":"mac-b","mode":"peer","reading":{"receivedAt":1,"status":{"capacity":2,"running":2,"cores":8}}},{"id":"d_c","name":"mac-c","mode":"peer","error":"unreachable"},{"id":"d_d","name":"mac-d","mode":"ssh"},{"id":"d_e","name":"mac-e","mode":"peer","reading":{"receivedAt":1,"status":{"capacity":1000,"running":0}}}],"self":{"name":"mac-a"}}"#
        let server = StubServer { request in
            switch request.target {
            case "/api/computers": return .json(list)
            case "/api/tasks": return .error(400, "computer-offline")
            default: return .error(404, "not-found")
            }
        }
        let model = SeatsModel(client: server.client())
        await model.loadComputers()
        XCTAssertEqual(model.computers.map(\.id), ["d_b", "d_c", "d_e"], "only the ones heya hands tasks to")
        XCTAssertEqual(model.computers.map(\.state), [.full, .offline, .online])
        XCTAssertEqual(model.computerSummary(""), "自动")
        XCTAssertEqual(model.computerSummary("local"), "mac-a")
        XCTAssertEqual(model.computerSummary("d_e"), "mac-e")
        let id = await model.createTask(CreateTaskRequest(prompt: "调研", computer: "d_c"))
        XCTAssertNil(id)
        XCTAssertEqual(model.taskError, "选的电脑离线了")
        XCTAssertEqual(try XCTUnwrap(server.requests.last?.json)["computer"] as? String, "d_c")
        let auto = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(CreateTaskRequest(prompt: "x"))) as? [String: Any])
        XCTAssertNil(auto["computer"], "Auto leaves it out")
    }

    /// A model only the Mac Heya is connected to runs and another computer do not go together:
    /// the seat says so, and with another computer picked it is greyed out saying where it runs; an older server's
    /// seats, which say nothing, are not.
    func testHereOnlySeatAndComputer() async throws {
        let seats = #"{"seats":[{"name":"sol","label":"Codex · ChatGPT 订阅 · GPT-6.1-Sol","adapter":"codex","model":"gpt-6.1-sol","effort":"medium","cost":"paid","private":true,"canMain":true,"canLead":true,"local":false,"hereOnly":true},{"name":"a","label":"A","adapter":"claude","model":null,"effort":null,"cost":"paid","private":true,"canMain":true,"canLead":true,"local":false}],"main":null,"roles":{"write":[],"review":[],"draft":[]}}"#
        let list = #"{"computers":[{"id":"d_b","name":"mac-b","mode":"peer","reading":{"receivedAt":1,"status":{"capacity":2,"running":0}}}],"self":{"name":"mac-a"}}"#
        let server = StubServer { request in
            switch request.target {
            case "/api/seats": return .json(seats)
            case "/api/computers": return .json(list)
            default: return .error(404, "not-found")
            }
        }
        let model = SeatsModel(client: server.client())
        await model.load()
        await model.loadComputers()
        XCTAssertTrue(model.hereOnly("sol"))
        XCTAssertFalse(model.hereOnly("a"))
        XCTAssertFalse(model.hereOnly(nil))
        let sol = try XCTUnwrap(model.seats.first { $0.name == "sol" }), a = try XCTUnwrap(model.seats.first { $0.name == "a" })
        XCTAssertEqual(model.awayNote(sol, computer: "d_b"), "只能在 mac-a 跑")
        XCTAssertNil(model.awayNote(sol, computer: ""), "Auto keeps it here")
        XCTAssertNil(model.awayNote(sol, computer: "local"))
        XCTAssertNil(model.awayNote(a, computer: "d_b"))
    }

    ///  review: the model page looks its seat up by the exact name `/app/ais` gives. A catalog
    /// names seats `agent/account:model@effort`, the same keys `/api/seats` returns, so the lookup
    /// finds them; anything else returns nil and is visible to the caller instead of being guessed.
    func testModelMenuFindsCatalogSeatNamesButNeverGuesses() async throws {
        let catalog = #"{"seats":[{"name":"example/subscription:model@high","label":"示例 · 示例模型","adapter":"claude","model":"model","effort":"high","cost":"paid","private":true,"canMain":true,"canLead":true,"local":false}],"main":null,"roles":{"write":[],"review":[],"draft":[]},"models":{"seats":{"example/subscription:model@high":[{"id":"model","label":"Example Model","efforts":["high"],"defaultEffort":"high"}]}}}"#
        let server = StubServer { _ in .json(catalog) }
        let model = SeatsModel(client: server.client())
        await model.load()
        let seat = try XCTUnwrap(model.seat(named: "example/subscription:model@high"))
        XCTAssertEqual(seat.model, "model")
        XCTAssertEqual(model.models?.seats[seat.name]?.first?.id, "model")
        XCTAssertNil(model.seat(named: "account:demo"))
        XCTAssertNil(model.seat(named: "subscription"))
        XCTAssertNil(model.seat(named: ""))
    }

    func testThreeSignedEndpointsAndBodies() async throws {
        let server = StubServer { request in
            switch request.target {
            case "/api/seats": return .json(seatsFixture)
            case "/api/seats/local-status": return .json(#"{"seats":[{"name":"x","state":"loaded"}]}"#)
            case "/api/tasks": return .json(#"{"id":123}"#)
            default: return .error(404, "not-found")
            }
        }
        let client = server.client()
        _ = try await client.seats()
        _ = try await client.localSeatStatus()
        let created = try await client.createTask(CreateTaskRequest(title: "修复", prompt: "核对并修复", cwd: "/work/project", seat: "x",
                                                                  allow: TaskSeatAllow(picks: [.write: "a", .review: "", .draft: ""]), model: "example", effort: "high"))
        XCTAssertEqual(created.id, 123)
        XCTAssertEqual(server.requests.map(\.method), ["GET", "GET", "POST"])
        XCTAssertEqual(server.requests.map(\.target), ["/api/seats", "/api/seats/local-status", "/api/tasks"])
        XCTAssertNil(server.requests[0].body)
        XCTAssertNil(server.requests[1].body)
        let body = try XCTUnwrap(server.requests[2].json)
        XCTAssertEqual(body["title"] as? String, "修复")
        XCTAssertEqual(body["prompt"] as? String, "核对并修复")
        XCTAssertEqual(body["cwd"] as? String, "/work/project")
        XCTAssertEqual(body["seat"] as? String, "x")
        XCTAssertEqual(body["model"] as? String, "example")
        XCTAssertEqual(body["effort"] as? String, "high")
        let allow = try XCTUnwrap(body["allow"] as? [String: Any])
        XCTAssertEqual(allow["write"] as? String, "a")
        XCTAssertTrue(allow["review"] is NSNull)
        XCTAssertTrue(allow["draft"] is NSNull)
        for request in server.requests {
            XCTAssertEqual(request.header("X-Heya-Device"), "dev-1")
            XCTAssertTrue(request.signatureValid(publicKey: Fixture.key().publicKeyX963))
            XCTAssertFalse(String(decoding: request.body ?? Data(), as: UTF8.self).contains(Fixture.privateKeyRaw.base64EncodedString()))
        }
        _ = try await client.createTask(CreateTaskRequest(title: "旧配置", prompt: "执行"))
        XCTAssertEqual(server.requests.last?.json as NSDictionary?, ["title": "旧配置", "prompt": "执行"] as NSDictionary)
    }

    func testSeatSwitchAndEffortUseOnlyTheChatQueue() async throws {
        let server = StubServer { request in
            switch request.target {
            case "/api/seats": return .json(seatsFixture)
            case "/api/messages": return .json(#"{"requestId":"app:ok"}"#)
            default: return .error(404, "not-found")
            }
        }
        let chat = ChatModel(client: server.client(), queue: SendQueue(store: MemoryOutboxStore()), sleep: SleepRecorder(.hang).sleep)
        defer { chat.stop() }
        await chat.seats.load()
        XCTAssertTrue(server.requests(to: "/api/seats/local-status").isEmpty, "normal loading never probes local models")
        XCTAssertTrue(chat.seats.selectMain(seat: "x", effort: "max", chat: chat))
        XCTAssertEqual(chat.queue.items.map(\.text), ["/seat x"])
        XCTAssertTrue(chat.queue.items.allSatisfy(\.isCommand))
        await eventually { server.requests(to: "/api/messages").count == 1 }
        await eventually { chat.queue.items.isEmpty }
        XCTAssertTrue(chat.seats.selectMain(seat: "a", effort: "high", chat: chat))
        XCTAssertEqual(chat.queue.items.map(\.text), ["/effort high"])
        await eventually { server.requests(to: "/api/messages").count == 2 }
        XCTAssertEqual(server.requests(to: "/api/messages").compactMap { $0.json?["text"] as? String }, ["/seat x", "/effort high"])
        XCTAssertFalse(chat.seats.selectMain(seat: "a", effort: "medium", chat: chat))
        XCTAssertFalse(chat.seats.selectMain(seat: "missing", effort: "max", chat: chat))
        XCTAssertTrue(ChatModel.isCommand("/seat x"))
    }

    func testCreateTaskPreservesCodesAndShowsChineseErrors() async throws {
        let expected = ["title": "标题不能为空或太长", "prompt": "要做什么不能为空或太长", "cwd": "目录不存在",
                        "cwd-private": "不能放在 Heya 的私有目录里", "seat": "没有这个座位", "seat-lead": "这个座位不能主导任务",
                        "allow": "派单座位不对", "seat-kind-conflict": "座位和类型不能同时选", "seat-disabled": "选的座位已停用",
                        "future-error": "没开成：future-error"]
        let server = StubServer()
        let client = server.client()
        let model = SeatsModel(client: client)
        for (code, text) in expected {
            server.setHandler { _ in .error(400, code) }
            do { _ = try await client.createTask(CreateTaskRequest(title: "x", prompt: "y")); XCTFail("expected error") }
            catch { XCTAssertEqual((error as? APIError)?.code, code) }
            let success = await model.createTask(CreateTaskRequest(title: "x", prompt: "y"))
            XCTAssertNil(success)
            XCTAssertEqual(model.taskError, text)
            XCTAssertFalse(model.creatingTask)
        }
        server.setHandler { _ in .json(#"{"id":1}"#) }
        let success = await model.createTask(CreateTaskRequest(title: "x", prompt: "y"))
        XCTAssertNotNil(success)
        XCTAssertNil(model.taskError)
    }

    func testSwitchingASeatSignsThePutReloadsTheStatesAndSaysWhyItFailed() async throws {
        var disabled = false
        let server = StubServer { request in
            switch request.target {
            case "/api/seats": return .json(seatsFixture)
            case "/api/seats/disabled":
                disabled = (request.json?["disabled"] as? Bool) ?? disabled
                return .json(#"{"name":"x","disabled":\#(disabled),"changed":true}"#)
            case "/api/seats/status": return .json(#"{"seats":[{"name":"x","state":"idle","disabled":\#(disabled),"switchable":true}]}"#)
            default: return .error(404, "not-found")
            }
        }
        let model = SeatsModel(client: server.client())
        await model.load()
        await model.setDisabled("x", true)
        XCTAssertEqual(server.requests(to: "/api/seats/disabled").last?.method, "PUT")
        XCTAssertEqual(server.requests(to: "/api/seats/disabled").last?.json as NSDictionary?, ["name": "x", "disabled": true] as NSDictionary)
        XCTAssertTrue(try XCTUnwrap(server.requests(to: "/api/seats/disabled").last).signatureValid(publicKey: Fixture.key().publicKeyX963))
        XCTAssertEqual(model.statuses["x"]?.disabled, true)
        XCTAssertEqual(model.statuses["x"]?.stateText, "已停用")
        XCTAssertNil(model.switchError)
        XCTAssertTrue(model.switching.isEmpty)
        await model.setDisabled("x", false)
        XCTAssertEqual(model.statuses["x"]?.disabled, false)

        for (code, reason) in ["seat-switch": "这个座位不归派单管，开关不了", "aiw-config": "Mac 上的派单配置读写不了，请在 Mac 上看看", "later": "请重试（later）"] {
            server.setHandler { request in
                request.target == "/api/seats/disabled" ? .error(code == "aiw-config" ? 503 : 400, code) : .json(#"{"seats":[]}"#)
            }
            await model.setDisabled("x", true)
            XCTAssertEqual(model.switchError, "X 没停成：\(reason)")
        }
    }

    func testALateOlderStatusDoesNotUndoANewerOne() async {
        var calls = 0
        let server = StubServer { request in
            guard request.target == "/api/seats/status" else { return .error(404, "not-found") }
            calls += 1
            return calls == 1 ? .json(#"{"seats":[{"name":"x","state":"idle","disabled":false,"switchable":true}]}"#).delayed(0.3)
                : .json(#"{"seats":[{"name":"x","state":"idle","disabled":true,"switchable":true}]}"#)
        }
        let model = SeatsModel(client: server.client())
        async let poll: Void = model.loadStatus()
        await eventually { calls == 1 }
        await model.loadStatus()
        await poll
        XCTAssertEqual(model.statuses["x"]?.disabled, true)
    }

    // MARK:

    /// a leads (Claude Code) and is second in the review order; x leads too and aiw lists it; w and q only take
    /// dispatched work; l is local, not in aiw.
    private static let table = #"{"seats":[{"name":"a","label":"A","adapter":"claude","model":null,"effort":null,"cost":"paid","private":true,"canMain":true,"canLead":true,"local":false},{"name":"x","label":"X","adapter":"codex","model":null,"effort":null,"cost":"paid","private":true,"canMain":true,"canLead":true,"local":false},{"name":"w","label":"W","adapter":"aiw","model":null,"effort":null,"cost":"free","private":false,"canMain":false,"canLead":false,"local":false},{"name":"q","label":"Q","adapter":"aiw","model":null,"effort":null,"cost":"free","private":false,"canMain":false,"canLead":false,"local":false},{"name":"l","label":"L","adapter":"claude","model":null,"effort":null,"cost":"free","private":true,"canMain":true,"canLead":true,"local":true}],"main":{"seat":"x","label":"X","model":null,"effort":null},"roles":{"write":["x","w"],"review":["q","a"],"draft":[]}}"#

    private static func status(off: [String] = [], dispatch: String = #"{"off":false,"until":null}"#) -> String {
        let rows = ["x", "w", "q"].map { #"{"name":"\#($0)","state":"idle","disabled":\#(off.contains($0)),"switchable":true}"# }
            + [#"{"name":"a","state":"idle"}"#, #"{"name":"l","state":"idle"}"#]
        return #"{"seats":[\#(rows.joined(separator: ","))],"dispatch":\#(dispatch)}"#
    }

    private func seatsModel(_ status: @escaping () -> String) async -> SeatsModel {
        let server = StubServer { request in
            switch request.target {
            case "/api/seats": return .json(Self.table)
            case "/api/seats/status": return .json(status())
            default: return .error(404, "not-found")
            }
        }
        let model = SeatsModel(client: server.client())
        await model.load()
        await model.loadStatus()
        return model
    }

    func testNewTaskDefaultsFollowTheOrderTheSeatSwitchesAndDispatch() async {
        var status = Self.status()
        let model = await seatsModel { status }
        XCTAssertEqual(SeatRole.allCases.map { model.defaultSeat(for: $0) }, ["x", "q", nil], "the first in each order; an empty order: none")

        status = Self.status(off: ["x"])
        await model.loadStatus()
        XCTAssertEqual(model.defaultSeat(for: .write), "w", "a seat switched off is skipped")
        status = Self.status(off: ["x", "w", "q"])
        await model.loadStatus()
        XCTAssertEqual(SeatRole.allCases.map { model.defaultSeat(for: $0) }, [nil, "a", nil], "all off: none, past a seat with no switch")

        status = Self.status(dispatch: #"{"off":true,"until":null}"#)
        await model.loadStatus()
        XCTAssertEqual(model.dispatch, DispatchState(off: true))
        XCTAssertEqual(SeatRole.allCases.map { model.defaultSeat(for: $0) }, [nil, nil, nil], "dispatch off: none, though every seat is on")

        status = #"{"seats":[]}"#
        await model.loadStatus()
        XCTAssertNil(model.dispatch, "a server that does not say")
        XCTAssertEqual(model.defaultSeat(for: .write), "x")
    }

    func testNewTaskListsSeatsThatTakeWorkTheOffOnesIncluded() async {
        var status = Self.status(off: ["w"])
        let model = await seatsModel { status }
        XCTAssertEqual(model.allowOptions(for: .write).map(\.name), ["x", "w", "q"],
                       "aiw's seats, the one switched off too (greyed out in the menu, #418); not Claude Code's or the local one")
        XCTAssertEqual(model.allowOptions(for: .review).map(\.name), ["a", "x", "w", "q"], "and the role's own order")
        XCTAssertEqual(model.leadSeats().map(\.name), ["a", "x", "l"])
        XCTAssertEqual(model.leadOptions.map(\.name), ["a", "x", "l"])
        XCTAssertEqual(model.defaultLeadSeat, "x", "the main chat's seat")
        XCTAssertEqual(model.startingLeadSeat(saved: nil), "x", "nothing started yet")
        XCTAssertEqual(model.startingLeadSeat(saved: "l"), "l", "the last task's leader")
        XCTAssertEqual(model.startingLeadSeat(saved: ""), "", "Default picked last time")
        XCTAssertEqual(model.startingLeadSeat(saved: "w"), "x", "one that cannot lead")
        XCTAssertEqual(model.switchableSeats.map(\.name), ["x", "w", "q"])
        XCTAssertEqual(model.places("x"), "写代码第 1")
        XCTAssertEqual(model.places("q"), "评审第 1")
        XCTAssertEqual(model.places("a"), "评审第 2")
        XCTAssertNil(model.places("l"))
        XCTAssertEqual(model.summary, "派单开着 · 1 个座位停用")

        status = Self.status(off: ["x"], dispatch: #"{"off":true,"until":1792693600000}"#)
        await model.loadStatus()
        XCTAssertEqual(model.leadSeats().map(\.name), ["a", "l"], "heya refuses a leader that is off")
        XCTAssertEqual(model.leadOptions.map(\.name), ["a", "x", "l"], "the Seat menu still lists it, greyed out")
        XCTAssertEqual(model.defaultLeadSeat, "a")
        XCTAssertEqual(model.startingLeadSeat(saved: "x"), "a", "the last task's leader went off")
        XCTAssertEqual(model.summary, "派单关着 · 1 个座位停用")

        status = #"{"seats":[]}"#
        await model.loadStatus()
        XCTAssertEqual(model.allowOptions(for: .draft).map(\.name), ["x", "w", "q"], "before aiw's list is known: all but Claude Code's")
        XCTAssertEqual(model.allowOptions(for: .review).map(\.name), ["a", "x", "w", "q"])
        XCTAssertEqual(model.summary, "派单开关、座位开关和派单顺序")
    }

    func testANewTaskSendsOnlyTheRolesTheOwnerPicked() async throws {
        XCTAssertNil(TaskSeatAllow.picked([:]), "nothing picked: allow is left out and heya follows the Mac's settings")
        let server = StubServer { _ in .json(#"{"id":7}"#) }
        let model = SeatsModel(client: server.client())
        var request = CreateTaskRequest(prompt: "做")
        request.allow = TaskSeatAllow.picked([.write: "x", .draft: ""])
        let created = await model.createTask(request)
        XCTAssertNotNil(created)
        let allow = try XCTUnwrap(server.requests.last?.json?["allow"] as? [String: Any])
        XCTAssertEqual(allow["write"] as? String, "x")
        XCTAssertTrue(allow["draft"] is NSNull, "不用 is null")
        XCTAssertNil(allow["review"], "a role left alone is left out")
        let plain = await model.createTask(CreateTaskRequest(prompt: "做"))
        XCTAssertNotNil(plain)
        XCTAssertNil(server.requests.last?.json?["allow"])
    }

    func testTheDispatchSwitchSignsThePutAndReadsTheStateBack() async throws {
        var off = false
        let server = StubServer { request in
            switch request.target {
            case "/api/dispatch":
                off = (request.json?["off"] as? Bool) ?? off
                return .json(#"{"off":\#(off),"until":\#(off ? "1792693600000" : "null")}"#)
            case "/api/seats/status": return .json(#"{"seats":[],"dispatch":{"off":\#(off),"until":\#(off ? "1792693600000" : "null")}}"#)
            default: return .error(404, "not-found")
            }
        }
        let model = SeatsModel(client: server.client())
        await model.setDispatch(off: true, span: .twoHours)
        let put = try XCTUnwrap(server.requests(to: "/api/dispatch").last)
        XCTAssertEqual(put.method, "PUT")
        XCTAssertEqual(put.json as NSDictionary?, ["off": true, "for": "2h"] as NSDictionary)
        XCTAssertTrue(put.signatureValid(publicKey: Fixture.key().publicKeyX963))
        XCTAssertEqual(model.dispatch, DispatchState(off: true, until: 1792693600000))
        XCTAssertNil(model.switchError)
        XCTAssertFalse(model.switchingDispatch)

        await model.setDispatch(off: false)
        XCTAssertEqual(server.requests(to: "/api/dispatch").last?.json as NSDictionary?, ["off": false] as NSDictionary, "turning it on names no span")
        XCTAssertEqual(model.dispatch, DispatchState(off: false))

        server.setHandler { request in
            request.target == "/api/dispatch" ? .error(503, "aiw-state") : .json(#"{"seats":[],"dispatch":{"off":false,"until":null}}"#)
        }
        await model.setDispatch(off: true)
        XCTAssertEqual(server.requests(to: "/api/dispatch").last?.json as NSDictionary?, ["off": true, "for": "midnight"] as NSDictionary)
        XCTAssertEqual(model.switchError, "派单没关成：Mac 上 aiw 的状态目录写不进去，请在 Mac 上看看")
        XCTAssertEqual(model.dispatch?.off, false)
    }

    func testDispatchStateReadsLenientlyAndSaysWhenItEnds() throws {
        func dispatch(_ json: String) throws -> DispatchState? {
            try JSONDecoder().decode(SeatStatusList.self, from: Data(#"{"seats":[],"dispatch":\#(json)}"#.utf8)).dispatch
        }
        XCTAssertEqual(try dispatch(#"{"off":true,"until":1792693600000.0}"#), DispatchState(off: true, until: 1792693600000))
        XCTAssertEqual(try dispatch(#"{"off":true,"until":null,"since":1}"#), DispatchState(off: true))
        XCTAssertEqual(try dispatch(#"{"off":false,"until":1792693600000}"#), DispatchState(off: false), "an end only counts while off")
        XCTAssertNil(try dispatch(#"{"off":"yes"}"#))
        XCTAssertNil(try dispatch("null"))
        XCTAssertNil(try JSONDecoder().decode(SeatStatusList.self, from: Data(#"{"seats":[]}"#.utf8)).dispatch)

        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Asia/Bangkok")!
        let now = calendar.date(from: DateComponents(year: 2026, month: 10, day: 31, hour: 10, minute: 13))!
        let ms = { (date: Date) in Int64(date.timeIntervalSince1970 * 1000) }
        let midnight = calendar.date(from: DateComponents(year: 2026, month: 11, day: 1))!
        let later = calendar.date(from: DateComponents(year: 2026, month: 10, day: 31, hour: 12, minute: 13))!
        XCTAssertEqual(DispatchState(off: true).untilText(now: now, calendar: calendar), "直到你打开")
        XCTAssertEqual(DispatchState(off: true, until: ms(midnight)).untilText(now: now, calendar: calendar), "到今晚 12 点")
        XCTAssertEqual(DispatchState(off: true, until: ms(later)).untilText(now: now, calendar: calendar), "到 12:13")
        XCTAssertEqual(DispatchSpan.of(nil, calendar: calendar), .forever)
        XCTAssertEqual(DispatchSpan.of(ms(midnight), calendar: calendar), .midnight)
        XCTAssertEqual(DispatchSpan.of(ms(later), calendar: calendar), .twoHours)
    }

    func testLocalStatusIsFetchedOnDemand() async {
        let server = StubServer { request in
            if request.target == "/api/seats" { return .json(seatsFixture) }
            return .json(#"{"seats":[{"name":"x","state":"loaded"}]}"#)
        }
        let model = SeatsModel(client: server.client())
        await model.load()
        XCTAssertTrue(model.localStates.isEmpty)
        await model.loadLocalStatus()
        XCTAssertEqual(model.localStates["x"], "loaded")
        server.setHandler { _ in .offline() }
        await model.loadLocalStatus()
        XCTAssertEqual(model.localStates["x"], "unreachable")
    }

    func testNewTaskFolderMenuReadsTheMacsRecentFoldersAndKeepsThemOnFailure() async throws {
        let server = StubServer { request in
            request.target == "/api/tasks/dirs" ? .json(#"{"dirs":["/Users/me/code/heya","/work/x"],"future":1}"#) : .error(404, "not-found")
        }
        let model = SeatsModel(client: server.client())
        await model.loadTaskDirs()
        XCTAssertEqual(model.taskDirs, ["/Users/me/code/heya", "/work/x"])
        XCTAssertEqual(server.requests.map(\.method), ["GET"])
        XCTAssertTrue(server.requests[0].signatureValid(publicKey: Fixture.key().publicKeyX963))
        server.setHandler { _ in .error(503, "busy") }
        await model.loadTaskDirs()
        XCTAssertEqual(model.taskDirs, ["/Users/me/code/heya", "/work/x"])
        XCTAssertEqual(NewTaskView.shortPath("/Users/me/code/heya"), "~/code/heya")
        XCTAssertEqual(NewTaskView.shortPath("/Users/me"), "~")
        XCTAssertEqual(NewTaskView.shortPath("/work/x"), "/work/x")
    }

    // MARK:

    /// a: Claude Code at its own medium; x: Codex on a model with ultra and a default of its own; l: local, no tiers;
    /// p: leads but takes no private work. The main chat is on a, its session raised to max.
    private static let tiered = #"{"seats":[{"name":"a","label":"A","adapter":"claude","model":"opus","effort":"medium","cost":"paid","private":true,"canMain":true,"canLead":true,"local":false},{"name":"x","label":"X","adapter":"codex","model":"astra","effort":null,"cost":"paid","private":true,"canMain":true,"canLead":true,"local":false},{"name":"l","label":"L","adapter":"claude","model":"qwen","effort":null,"cost":"free","private":true,"canMain":true,"canLead":true,"local":true},{"name":"p","label":"P","adapter":"claude","model":"opus","effort":"high","cost":"paid","private":false,"canMain":false,"canLead":true,"local":false}],"main":{"seat":"a","label":"A","model":"opus","effort":"max"},"roles":{"write":[],"review":[],"draft":[]},"models":{"claude":[],"codex":[],"seats":{"a":[{"id":"opus","label":"Opus","efforts":["low","medium","high","xhigh","max"],"defaultEffort":null},{"id":"sonnet","label":"Sonnet","efforts":["low"],"defaultEffort":null}],"x":[{"id":"astra","label":"Astra","efforts":["low","medium","high","xhigh","max","ultra"],"defaultEffort":"low"},{"label":"no id"}],"l":[{"id":"qwen","label":"qwen","efforts":[],"defaultEffort":null}]}}}"#

    private func tieredModel(_ table: String = SeatsTests.tiered, status: String = #"{"seats":[]}"#) async -> SeatsModel {
        let server = StubServer { request in
            switch request.target {
            case "/api/seats": return .json(table)
            case "/api/seats/status": return .json(status)
            default: return .error(404, "not-found")
            }
        }
        let model = SeatsModel(client: server.client())
        await model.load()
        await model.loadStatus()
        return model
    }

    func testModelsAreReadWithoutFailingTheSeats() throws {
        let response = try JSONDecoder().decode(SeatsResponse.self, from: Data(Self.tiered.utf8))
        XCTAssertEqual(response.models?.seats["x"]?.map(\.id), ["astra"], "an option this app cannot read is dropped")
        XCTAssertEqual(response.models?.seats["x"]?.first?.defaultEffort, "low")
        XCTAssertEqual(response.models?.seats["l"]?.first?.efforts, [])
        for broken in [#""models":5"#, #""models":{"seats":[1]}"#, #""models":{"seats":{"a":7}}"#] {
            let text = Self.tiered.replacingOccurrences(of: #""main""#, with: broken + #","main""#)
                .replacingOccurrences(of: #","models":{"claude""#, with: #","unused":{"claude""#)
            let other = try JSONDecoder().decode(SeatsResponse.self, from: Data(text.utf8))
            XCTAssertEqual(other.seats.count, 4, broken)
            XCTAssertTrue(other.models?.seats.isEmpty ?? true, broken)
        }
        let old = try JSONDecoder().decode(SeatsResponse.self, from: Data(seatsFixture.utf8))
        XCTAssertNil(old.models, "a server from before the models")
    }

    func testEffortFollowsTheLeadSeatsModel() async {
        let model = await tieredModel()
        XCTAssertEqual(model.efforts(forLead: "a"), ["low", "medium", "high", "xhigh", "max"], "its model's, not Sonnet's")
        XCTAssertEqual(model.defaultEffort(forLead: "a"), "medium", "the seat's own tier, not the main session's max")
        XCTAssertEqual(model.efforts(forLead: "x").last, "ultra")
        XCTAssertEqual(model.defaultEffort(forLead: "x"), "low", "no tier of its own: the model's default")
        XCTAssertEqual(model.efforts(forLead: "l"), [], "a local model takes no tiers")
        XCTAssertNil(model.defaultEffort(forLead: "l"))
        XCTAssertEqual(model.efforts(forLead: "p"), SeatEffort.values, "heya lists no models for it: every tier")
        XCTAssertEqual(model.efforts(forLead: "gone"), SeatEffort.values)
        XCTAssertEqual(model.defaultTaskLead?.name, "a", "Default leads from the main chat's seat")
        XCTAssertEqual(model.efforts(forLead: ""), model.efforts(forLead: "a"))
        XCTAssertEqual(model.defaultEffort(forLead: ""), "medium")

        let off = await tieredModel(status: #"{"seats":[{"name":"a","state":"idle","disabled":true}]}"#)
        XCTAssertNil(off.defaultTaskLead, "the main chat's seat is off: no seat, as heya starts it")
        XCTAssertEqual(off.efforts(forLead: ""), SeatEffort.values, "no seat: Claude Code's own tiers")
        XCTAssertNil(off.defaultEffort(forLead: ""))

        let open = await tieredModel(Self.tiered.replacingOccurrences(of: #""main":{"seat":"a""#, with: #""main":{"seat":"p""#))
        XCTAssertNil(open.defaultTaskLead, "a seat that takes no private work does not lead a task left on Default")

        let old = await tieredModel(Self.tiered.replacingOccurrences(of: #","models":{"#, with: #","unused":{"#))
        XCTAssertNil(old.models)
        XCTAssertEqual(old.efforts(forLead: "l"), SeatEffort.values, "a server without models: every tier, as before")
        XCTAssertEqual(old.defaultEffort(forLead: "a"), "medium")
    }

    /// Labels as heya writes them: a name, and " · model" when the name does not carry it.
    private static let named = #"{"seats":[{"name":"c","label":"Codex · gpt-6.1-sol","adapter":"codex","model":"gpt-6.1-sol","effort":"high","cost":"paid","private":true,"canMain":true,"canLead":true,"local":false},{"name":"o","label":"Opus 5.5","adapter":"claude","model":"claude-opus-5-5","effort":"xhigh","cost":"paid","private":true,"canMain":true,"canLead":true,"local":false},{"name":"s","label":"Opus 5.5","short":"Opus","adapter":"claude","model":"claude-opus-5-5","effort":"medium","cost":"paid","private":true,"canMain":true,"canLead":true,"local":false},{"name":"x","label":"Codex","adapter":"codex","model":"astra","effort":"high","cost":"paid","private":true,"canMain":true,"canLead":true,"local":false},{"name":"l","label":"本地 Qwen3.6 35B","adapter":"claude","model":"qwen3.6","effort":null,"cost":"free","private":true,"canMain":true,"canLead":true,"local":true},{"name":"w","label":"WorkBuddy","adapter":"aiw","model":null,"effort":null,"cost":"free","private":false,"canMain":false,"canLead":false,"local":false}],"main":null,"roles":{"write":[],"review":[],"draft":[]},"models":{"seats":{"o":[{"id":"claude-opus-5-5","label":"Opus 5.5","efforts":["low"]}],"s":[{"id":"claude-opus-5-5","label":"Opus 5.5","efforts":["low"]}],"x":[{"id":"astra","label":"Astra","efforts":["low"]}],"l":[{"id":"qwen3.6","label":"qwen3.6","efforts":[]}]}}}"#

    func testPanelRowsNameTheModelOnceThenTheTier() async {
        let model = await tieredModel(Self.named)
        let detail = { (name: String) in model.seats.first { $0.name == name }.flatMap(model.panelDetail(for:)) }
        XCTAssertEqual(detail("c"), "gpt-6.1-sol · 高", "the model from the label, after the short name")
        XCTAssertEqual(detail("o"), "很高", "the name is the model already")
        XCTAssertEqual(detail("s"), "Opus 5.5 · 中", "a short name leaves the model to the second line")
        XCTAssertEqual(detail("x"), "Astra · 高", "a name without its model: heya's name for it")
        XCTAssertNil(detail("l"), "its name carries the model, and it has no tier")
        XCTAssertNil(detail("w"), "nothing to add")
    }

    /// An older heya sends no list of models.
    private static let unlisted = #"{"seats":[{"name":"x","label":"Codex","adapter":"codex","model":"astra","effort":"high","cost":"paid","private":true,"canMain":true,"canLead":true,"local":false},{"name":"o","label":"Opus","adapter":"claude","model":"opus","effort":null,"cost":"paid","private":true,"canMain":true,"canLead":true,"local":false},{"name":"n","label":"","adapter":"aiw","model":"doubao-fast","effort":null,"cost":"free","private":false,"canMain":false,"canLead":false,"local":false},{"name":"w","label":"WorkBuddy","adapter":"aiw","model":null,"effort":null,"cost":"free","private":false,"canMain":false,"canLead":false,"local":false}],"main":null,"roles":{"write":[],"review":[],"draft":[]}}"#

    func testPanelRowsWithoutHeyasListTakeTheSeatsOwnModel() async {
        let model = await tieredModel(Self.unlisted)
        let detail = { (name: String) in model.seats.first { $0.name == name }.flatMap(model.panelDetail(for:)) }
        XCTAssertEqual(detail("x"), "astra · 高", "the seat's own model id when heya lists none ")
        XCTAssertNil(detail("o"), "the name says the model already, and there is no tier")
        XCTAssertEqual(detail("n"), "doubao-fast", "no label and no tier: the model alone")
        XCTAssertNil(detail("w"), "nothing to add")
    }

    /// The New task page's buttons name what the task gets.
    func testSeatButtonNamesTheLeaderAndTheTierItRunsAt() async {
        let model = await tieredModel()
        XCTAssertEqual(model.leadSummary(seat: "", effort: ""), "A · 中", "Default: the main chat's seat at its own tier")
        XCTAssertEqual(model.leadSummary(seat: "x", effort: "high"), "X · 高")
        L.with(.en) { XCTAssertEqual(model.leadSummary(seat: "x", effort: "high"), "X · High") }
        XCTAssertEqual(model.leadSummary(seat: "x", effort: ""), "X · 低", "the model's default when the seat has no tier")
        XCTAssertEqual(model.leadSummary(seat: "l", effort: ""), "L", "a local model has no tiers")
        XCTAssertEqual(model.leadSummary(seat: "gone", effort: ""), "gone", "a seat heya no longer lists keeps its name")

        let off = await tieredModel(status: #"{"seats":[{"name":"a","state":"idle","disabled":true,"switchable":true},{"name":"x","state":"idle","disabled":true,"switchable":true}]}"#)
        XCTAssertEqual(off.leadSummary(seat: "x", effort: "high"), "X · 已关闭 · 高", "switched off since it was picked")
        XCTAssertEqual(off.leadSummary(seat: "", effort: ""), "没有可用的 Agent", "Default leads from no seat while the main chat's is off")
    }

    /// The Seat panel's Model row (as the Mac's Model chip): the seat's models for this task only.
    func testATaskCanRunOnAnotherOfItsSeatsModels() async {
        let model = await tieredModel()
        XCTAssertEqual(model.taskModels(forLead: "a").map(\.id), ["opus", "sonnet"])
        XCTAssertEqual(model.taskModels(forLead: "").map(\.id), ["opus", "sonnet"], "Default: the main chat's seat's")
        XCTAssertEqual(model.taskModels(forLead: "x"), [], "only its own model: nothing to pick")
        XCTAssertEqual(model.taskModels(forLead: "l"), [], "a local seat keeps its model")
        XCTAssertEqual(model.ownModelLabel(forLead: "a"), "Opus")
        XCTAssertEqual(model.efforts(forLead: "a", model: "sonnet"), ["low"], "the picked model's tiers")
        XCTAssertEqual(model.defaultEffort(forLead: "a", model: "sonnet"), "low", "the seat's medium it does not take")
        XCTAssertEqual(model.defaultEffort(forLead: "a", model: "opus"), "medium", "the seat's own tier it takes")
        XCTAssertNil(model.taskModel(forLead: "x", model: "sonnet"), "a pick for another seat does not count")
        XCTAssertEqual(model.efforts(forLead: "x", model: "sonnet").last, "ultra")
        XCTAssertEqual(model.leadSummary(seat: "a", effort: "", model: "sonnet"), "A · Sonnet · 低")
        XCTAssertEqual(model.leadSummary(seat: "", effort: "", model: ""), "A · 中", "the seat's own as before")
        XCTAssertEqual(model.leadSeat("")?.name, "a")
    }

    func testDispatchButtonSaysDefaultUntilARoleIsPicked() async {
        var status = Self.status(off: ["w"])
        let model = await seatsModel { status }
        L.with(.en) {
            XCTAssertEqual(model.dispatchSummary([:]), "Default")
            XCTAssertEqual(model.dispatchSummary([.review: "x", .write: ""]), "Coding None · Review X")
            XCTAssertEqual(model.dispatchDefaultLine(for: .review), "Follows roles · Q")
        }
        XCTAssertEqual(model.dispatchSummary([:]), "默认")
        XCTAssertEqual(model.dispatchSummary([.review: "x", .write: ""]), "写代码 不用 · 检查 X", "in the roles' order")
        XCTAssertEqual(SeatRole.allCases.map { model.dispatchValue(for: $0, [:]) }, ["默认 · X", "默认 · Q", "默认 · 不用"])
        XCTAssertEqual(model.dispatchValue(for: .write, [.write: "w"]), "W · 已关闭", "a pick switched off says so")
        XCTAssertEqual(model.dispatchValue(for: .review, [.review: ""]), "不用")
        XCTAssertEqual(model.dispatchDefaultLine(for: .review), "沿用分工 · Q")

        status = Self.status(dispatch: #"{"off":true,"until":null}"#)
        await model.loadStatus()
        XCTAssertEqual(model.dispatchSummary([:]), "已关闭", "dispatch off: Default gives every role none")
        XCTAssertEqual(model.dispatchSummary([.draft: "x"]), "起草 X")
        XCTAssertEqual(model.dispatchDefaultLine(for: .write), "不用 · 转活已关闭")
    }

    func testLockedTaskSendsMakersAndTheOptionsDecode() async throws {
        let lock = #"{"makers":[{"maker":"deepseek","label":"DeepSeek","lead":["deepseek-lead"],"dispatch":["deepseek"]},{"maker":"openai","label":"OpenAI","lead":["codex"],"dispatch":["codex","codex-sol"]}],"notice":["第一句","第二句"]}"#
        let server = StubServer { request in
            if request.target == "/api/tasks/lock" { return .json(lock) }
            if request.target == "/api/tasks" { return .json(#"{"id":9}"#) }
            return .error(404, "not-found")
        }
        let client = server.client()
        let options = try await client.taskLockOptions()
        XCTAssertEqual(options.makers.map(\.maker), ["deepseek", "openai"])
        XCTAssertEqual(options.makers.first { $0.maker == "openai" }?.lead, ["codex"])
        XCTAssertEqual(options.notice, ["第一句", "第二句"])

        _ = try await client.createTask(CreateTaskRequest(prompt: "x", seat: "deepseek-lead", lock: TaskLock(makers: ["deepseek"])))
        let body = try XCTUnwrap(server.requests(to: "/api/tasks").last?.json)
        let lockBody = try XCTUnwrap(body["lock"] as? [String: Any])
        XCTAssertEqual(lockBody["makers"] as? [String], ["deepseek"])

        _ = try await client.createTask(CreateTaskRequest(prompt: "y"))
        let plain = try XCTUnwrap(server.requests(to: "/api/tasks").last?.json)
        XCTAssertNil(plain["lock"], "an ordinary task sends no lock")
    }

    func testLockSummaryAndSeatMaker() async {
        let lock = #"{"makers":[{"maker":"deepseek","label":"DeepSeek","lead":["deepseek-lead"],"dispatch":["deepseek"]},{"maker":"openai","label":"OpenAI","lead":["codex"],"dispatch":["codex"]}],"notice":[]}"#
        let server = StubServer { request in
            switch request.target {
            case "/api/seats": return .json(Self.table)
            case "/api/tasks/lock": return .json(lock)
            default: return .error(404, "not-found")
            }
        }
        let model = SeatsModel(client: server.client())
        await model.load()
        await model.loadLockOptions()
        XCTAssertEqual(model.seatMaker("deepseek-lead")?.maker, "deepseek")
        XCTAssertEqual(model.seatMaker("deepseek-lead")?.label, "DeepSeek")
        XCTAssertEqual(model.seatMaker("codex")?.maker, "openai")
        XCTAssertNil(model.seatMaker("claude"), "a seat outside any maker has none")
        XCTAssertEqual(model.lockSummary(locked: false, seat: "deepseek-lead"), "已关闭")
        XCTAssertEqual(model.lockSummary(locked: true, seat: "deepseek-lead"), "DeepSeek")
        XCTAssertEqual(model.lockSummary(locked: true, seat: "codex"), "OpenAI")
        XCTAssertEqual(model.lockSummary(locked: true, seat: "claude"), "已关闭")
    }

    /// New task offers Delegation and the lock only with a seat table: a friend's Mac, whose seats come from its
    /// accounts (`recommended`) or that has none, leaves both to the default split.
    func testDelegationAndLockAreTheOwnersOnly() async {
        for (body, offered) in [(Self.table, true),
                                (Self.table.replacingOccurrences(of: #""roles":"#, with: #""recommended":{"write":["codex"],"review":[],"draft":[]},"roles":"#), false),
                                (#"{"seats":[],"main":null,"roles":{"write":[],"review":[],"draft":[]}}"#, false)] {
            let server = StubServer { request in
                request.target == "/api/seats" ? .json(body) : .error(404, "not-found")
            }
            let model = SeatsModel(client: server.client())
            await model.load()
            XCTAssertEqual(model.offersDelegationAndLock, offered, body)
        }
        XCTAssertEqual(L.with(.zhHans) { L.newTask.dispatch }, "委派")
        XCTAssertEqual(L.with(.zhHans) { L.newTask.lock }, "只用一家厂商")
        XCTAssertEqual(L.with(.en) { L.newTask.lock }, "One provider only")
    }
}
